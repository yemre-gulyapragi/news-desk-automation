"""
Bülten yedek spikeri: baz spiker videosuna günün sesiyle dudak senkronu (Wav2Lip, CPU).

Resmi Wav2Lip (Rudrabha/Wav2Lip) inference.py'den uyarlandı. Farklar:
  - Yüz kutuları bir kez hesaplanır ve --faces-cache dosyasına yazılır; sonraki
    çalıştırmalarda yüz tespiti (en pahalı adım) atlanır.
  - Ses baz videodan uzunsa kareler ileri-geri (boomerang) döngüyle uzatılır.
  - --detect-only ile yalnızca yüz önbelleği üretilir.
  - Çıktı ffmpeg ile h264/aac mp4 olarak yazılır.

Kullanım (WAV2LIP_DIR içinde çalıştırılır, Node tarafı cwd'yi ayarlar):
  python scripts/wav2lip-anchor.py --wav2lip-dir /opt/Wav2Lip --face base.mp4 \
      --audio ses.wav --outfile spiker.mp4 --checkpoint checkpoints/wav2lip_gan.pth \
      --faces-cache base.mp4.faces.json --ffmpeg ffmpeg
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile

parser = argparse.ArgumentParser(description="Wav2Lip CPU dudak senkronu (bülten spikeri)")
parser.add_argument("--wav2lip-dir", required=True, help="Wav2Lip repo klasörü (models/, face_detection/, audio.py)")
parser.add_argument("--face", required=True, help="Baz spiker videosu (mp4)")
parser.add_argument("--audio", default="", help="16 kHz mono wav (detect-only'de gerekmez)")
parser.add_argument("--outfile", default="", help="Çıktı mp4")
parser.add_argument("--checkpoint", default="", help="wav2lip_gan.pth veya wav2lip.pth")
parser.add_argument("--faces-cache", required=True, help="Yüz kutuları JSON dosyası (yoksa üretilir)")
parser.add_argument("--ffmpeg", default="ffmpeg")
parser.add_argument("--pads", nargs=4, type=int, default=[0, 10, 0, 0], help="Yüz kutusu payı: üst alt sol sağ")
parser.add_argument("--resize-factor", type=int, default=1)
parser.add_argument("--wav2lip-batch-size", type=int, default=64)
parser.add_argument("--face-det-batch-size", type=int, default=4)
parser.add_argument("--threads", type=int, default=0, help="torch iş parçacığı sayısı (0 = varsayılan)")
parser.add_argument("--max-seconds", type=float, default=0, help="Baz videodan en fazla bu kadar saniye kare oku")
parser.add_argument("--detect-only", action="store_true", help="Yalnızca yüz önbelleği üret")
parser.add_argument("--nosmooth", action="store_true")
args = parser.parse_args()

W2L = os.path.abspath(args.wav2lip_dir)
if not os.path.isdir(os.path.join(W2L, "models")):
    print(f"HATA: Wav2Lip klasörü bulunamadı veya models/ yok: {W2L}", file=sys.stderr)
    sys.exit(2)
sys.path.insert(0, W2L)
os.chdir(W2L)

import numpy as np  # noqa: E402
import cv2  # noqa: E402
import torch  # noqa: E402

IMG_SIZE = 96
MEL_STEP = 16
device = "cpu"
if args.threads > 0:
    torch.set_num_threads(args.threads)


def log(msg):
    print(msg, flush=True)


def read_frames(path):
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise SystemExit(f"HATA: Baz video açılamadı: {path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    limit = int(args.max_seconds * fps) if args.max_seconds > 0 else 0
    frames = []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if args.resize_factor > 1:
            frame = cv2.resize(frame, (frame.shape[1] // args.resize_factor, frame.shape[0] // args.resize_factor))
        frames.append(frame)
        if limit and len(frames) >= limit:
            break
    cap.release()
    if not frames:
        raise SystemExit("HATA: Baz videoda kare yok")
    return frames, fps


def smooth_boxes(boxes, T=5):
    boxes = np.array(boxes, dtype=np.float64)
    out = boxes.copy()
    for i in range(len(boxes)):
        window = boxes[len(boxes) - T:] if i + T > len(boxes) else boxes[i : i + T]
        out[i] = np.mean(window, axis=0)
    return out


def detect_faces(frames):
    import face_detection  # Wav2Lip repo modülü

    detector = face_detection.FaceAlignment(face_detection.LandmarksType._2D, flip_input=False, device=device)
    batch = args.face_det_batch_size
    preds = []
    total = len(frames)
    for i in range(0, total, batch):
        preds.extend(detector.get_detections_for_batch(np.array(frames[i : i + batch])))
        if (i // batch) % 25 == 0:
            log(f"yüz tespiti {min(i + batch, total)}/{total}")
    pady1, pady2, padx1, padx2 = args.pads
    boxes = []
    last = None
    for rect, image in zip(preds, frames):
        if rect is None:
            if last is None:
                raise SystemExit("HATA: Baz videoda yüz bulunamadı. Yüz net ve kameraya dönük olmalı.")
            boxes.append(last)
            continue
        y1 = max(0, rect[1] - pady1)
        y2 = min(image.shape[0], rect[3] + pady2)
        x1 = max(0, rect[0] - padx1)
        x2 = min(image.shape[1], rect[2] + padx2)
        last = [int(x1), int(y1), int(x2), int(y2)]
        boxes.append(last)
    del detector
    if not args.nosmooth:
        boxes = smooth_boxes(boxes).astype(int).tolist()
    return boxes


def load_or_build_cache(frames):
    meta = {"frames": len(frames), "resize_factor": args.resize_factor, "pads": args.pads}
    if os.path.isfile(args.faces_cache):
        try:
            with open(args.faces_cache, encoding="utf-8") as fh:
                data = json.load(fh)
            if data.get("meta") == meta and len(data.get("boxes", [])) == len(frames):
                log(f"yüz önbelleği kullanıldı ({len(frames)} kare)")
                return data["boxes"]
            log("yüz önbelleği eski, yeniden hesaplanıyor")
        except Exception:
            log("yüz önbelleği okunamadı, yeniden hesaplanıyor")
    boxes = detect_faces(frames)
    os.makedirs(os.path.dirname(os.path.abspath(args.faces_cache)), exist_ok=True)
    with open(args.faces_cache, "w", encoding="utf-8") as fh:
        json.dump({"meta": meta, "boxes": boxes}, fh)
    log(f"yüz önbelleği yazıldı: {args.faces_cache}")
    return boxes


def boomerang_index(i, n):
    """0..n-1, n-2..1, 0..n-1 ... şeklinde ileri-geri döngü (kesme hissi olmaz)."""
    if n == 1:
        return 0
    period = 2 * (n - 1)
    k = i % period
    return k if k < n else period - k


def load_model(path):
    from models import Wav2Lip  # Wav2Lip repo modülü

    model = Wav2Lip()
    try:
        ckpt = torch.load(path, map_location="cpu", weights_only=False)
    except TypeError:
        ckpt = torch.load(path, map_location="cpu")
    state = {k.replace("module.", ""): v for k, v in ckpt["state_dict"].items()}
    model.load_state_dict(state)
    return model.to(device).eval()


def main():
    frames, fps = read_frames(args.face)
    log(f"baz video: {len(frames)} kare, {fps:.2f} fps, {frames[0].shape[1]}x{frames[0].shape[0]}")
    boxes = load_or_build_cache(frames)
    if args.detect_only:
        log("detect-only tamam")
        return

    if not args.audio or not os.path.isfile(args.audio):
        raise SystemExit("HATA: --audio wav dosyası gerekli")
    if not args.checkpoint or not os.path.isfile(args.checkpoint):
        raise SystemExit(f"HATA: checkpoint bulunamadı: {args.checkpoint}")
    if not args.outfile:
        raise SystemExit("HATA: --outfile gerekli")

    import audio  # Wav2Lip repo modülü (librosa)

    wav = audio.load_wav(args.audio, 16000)
    mel = audio.melspectrogram(wav)
    if np.isnan(mel.reshape(-1)).sum() > 0:
        raise SystemExit("HATA: Mel spektrogramda NaN var; ses dosyası bozuk olabilir")

    mel_chunks = []
    step = 80.0 / fps
    i = 0
    while True:
        start = int(i * step)
        if start + MEL_STEP > len(mel[0]):
            mel_chunks.append(mel[:, len(mel[0]) - MEL_STEP :])
            break
        mel_chunks.append(mel[:, start : start + MEL_STEP])
        i += 1
    total = len(mel_chunks)
    log(f"ses: {total} kare ({total / fps:.1f} sn); baz {len(frames)} kare, boomerang döngü")

    model = load_model(args.checkpoint)
    frame_h, frame_w = frames[0].shape[:2]
    tmpdir = tempfile.mkdtemp(prefix="w2l-")
    avi = os.path.join(tmpdir, "result.avi")
    out = cv2.VideoWriter(avi, cv2.VideoWriter_fourcc(*"DIVX"), fps, (frame_w, frame_h))

    batch = max(1, args.wav2lip_batch_size)
    for start in range(0, total, batch):
        idxs = [boomerang_index(j, len(frames)) for j in range(start, min(start + batch, total))]
        img_batch, mel_batch, coords_batch = [], [], []
        for j, idx in zip(range(start, start + len(idxs)), idxs):
            x1, y1, x2, y2 = boxes[idx]
            face = frames[idx][y1:y2, x1:x2]
            img_batch.append(cv2.resize(face, (IMG_SIZE, IMG_SIZE)))
            mel_batch.append(mel_chunks[j])
            coords_batch.append((y1, y2, x1, x2))
        img_np = np.asarray(img_batch)
        masked = img_np.copy()
        masked[:, IMG_SIZE // 2 :] = 0
        img_np = np.concatenate((masked, img_np), axis=3) / 255.0
        mel_np = np.asarray(mel_batch)
        mel_np = np.reshape(mel_np, [len(mel_np), mel_np.shape[1], mel_np.shape[2], 1])
        img_t = torch.FloatTensor(np.transpose(img_np, (0, 3, 1, 2))).to(device)
        mel_t = torch.FloatTensor(np.transpose(mel_np, (0, 3, 1, 2))).to(device)
        with torch.no_grad():
            pred = model(mel_t, img_t)
        pred = pred.cpu().numpy().transpose(0, 2, 3, 1) * 255.0
        for p, idx, (y1, y2, x1, x2) in zip(pred, idxs, coords_batch):
            frame = frames[idx].copy()
            frame[y1:y2, x1:x2] = cv2.resize(p.astype(np.uint8), (x2 - x1, y2 - y1))
            out.write(frame)
        if (start // batch) % 5 == 0:
            log(f"dudak senkronu {min(start + batch, total)}/{total}")
    out.release()

    cmd = [
        args.ffmpeg,
        "-y",
        "-loglevel",
        "error",
        "-i",
        avi,
        "-i",
        args.audio,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        "-movflags",
        "+faststart",
        args.outfile,
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    try:
        os.remove(avi)
        os.rmdir(tmpdir)
    except OSError:
        pass
    if result.returncode != 0 or not os.path.isfile(args.outfile):
        raise SystemExit(f"HATA: ffmpeg birleştirme başarısız: {result.stderr[-800:]}")
    log(f"tamam: {args.outfile}")


if __name__ == "__main__":
    main()
