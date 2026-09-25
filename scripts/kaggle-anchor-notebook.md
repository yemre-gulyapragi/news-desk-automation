# Ana spiker: Kaggle GPU not defteri (SadTalker)

Bülten Faz 3. Panel her gün hazırlık saatinde (varsayılan 17:45) sesi üretir ve bülteni `avatar_pending` durumunda
iş kuyruğuna koyar. Zamanlanmış Kaggle not defteri işi çeker, referans yüz görseli + günün sesiyle SadTalker'da
konuşan kadın spiker videosunu üretir ve panele yükler. Video yedeğe geçiş saatine (yayın − `bulletinFallbackMinutes`,
varsayılan 18:30) kadar gelmezse panel erkek sese geçip Wav2Lip yedeğini (scripts/wav2lip-setup.md) kullanır; o da
yoksa marka kartıyla devam eder. Geç gelen video saklanır ama kullanılmaz.

## 1. Panel tarafı

1. Yapay zeka API → Akşam bülteni → **Spiker**: "Otomatik" veya "Ana kadın spiker (Kaggle)". "Ana spiker adı" ekranda görünür.
2. Aynı kartta **Kaggle iş anahtarı → Anahtar üret**; anahtar bir kez gösterilir, kopyala.
3. Bülten → **Ana spiker (Kaggle)** kartına referans yüz görselini yükle (kameraya dönük, net, tek yüz, omuz üstü; jpg/png).
4. `NEXT_PUBLIC_APP_URL` genel HTTPS olmalı (Kaggle bu adrese istek atar). Kart "Hazır" demeli.

## 2. HTTP API (Authorization: Bearer <anahtar>)

| İstek | Açıklama |
| --- | --- |
| `GET /api/bulletin-jobs` | `{ jobs: [{ id, date, audioUrl, referenceImageUrl, audioDuration, deadlineAt, anchorName }] }` — bekleyen işler |
| `POST /api/bulletin-jobs` `{ "action": "claim", "id": "...", "message": "T4" }` | İş alındı bilgisi (panelde "Kaggle işi aldı") |
| `POST /api/bulletin-jobs` `{ "action": "error", "id": "...", "message": "..." }` | Hata bildirimi |
| `POST /api/bulletin-jobs/<id>/upload` | multipart alanı `video` (mp4) veya ham `video/mp4` gövde; yanıt `{ ok, used }` |

`audioUrl` herkese açık m4a (48 kHz aac); `referenceImageUrl` statik jpg. `deadlineAt` UTC ISO: bu saatten önce yükle.

## 3. Kaggle not defteri ayarları

- Accelerator: **GPU T4 x1** (veya P100). Internet: **On**. Persistence gerekmez.
- Add-ons → Secrets: `PANEL_URL` (örn. `https://panel.example.com`), `JOB_TOKEN` (panelden kopyalanan anahtar).
- Schedule: günlük, **14:50 UTC** (= 17:50 İstanbul, yaz/kış saati yok). Not defteri 25 dk boyunca iş bekler; hazırlık saati
  17:45 ise ses ~17:47'de hazır olur. Kaggle haftalık GPU kotası (~30 saat) günde ~10-15 dk kullanımla yeter.
- Tek hücre çalıştırma süresi 12 saatle sınırlı; bu akış 10-20 dk sürer.

## 4. Örnek not defteri (Python)

```python
# --- 1. Kurulum (her çalıştırmada ~3-4 dk) ---
import os, subprocess, sys
subprocess.run("git clone https://github.com/OpenTalker/SadTalker.git /kaggle/working/SadTalker", shell=True, check=True)
os.chdir("/kaggle/working/SadTalker")
subprocess.run("pip install -q -r requirements.txt", shell=True, check=True)
subprocess.run("pip install -q gfpgan", shell=True, check=True)
subprocess.run("bash scripts/download_models.sh", shell=True, check=True)   # checkpoints/ ve gfpgan/weights/

# --- 2. Panelden iş al ---
import time, json, requests
from kaggle_secrets import UserSecretsClient
secrets = UserSecretsClient()
PANEL = secrets.get_secret("PANEL_URL").rstrip("/")
HEADERS = {"Authorization": f"Bearer {secrets.get_secret('JOB_TOKEN')}"}

job = None
for attempt in range(25):                      # 25 dk boyunca dakikada bir bak
    r = requests.get(f"{PANEL}/api/bulletin-jobs", headers=HEADERS, timeout=30)
    r.raise_for_status()
    jobs = r.json().get("jobs", [])
    if jobs:
        job = jobs[0]
        break
    print("iş yok, bekleniyor…", attempt + 1)
    time.sleep(60)
if not job:
    raise SystemExit("Bugün iş yok; çıkılıyor.")

print("iş:", job["id"], job["date"], "son:", job["deadlineAt"])
requests.post(f"{PANEL}/api/bulletin-jobs", headers=HEADERS,
              json={"action": "claim", "id": job["id"], "message": "Kaggle T4 / SadTalker"}, timeout=30)

def report_error(msg):
    requests.post(f"{PANEL}/api/bulletin-jobs", headers=HEADERS,
                  json={"action": "error", "id": job["id"], "message": str(msg)[:500]}, timeout=30)

try:
    # --- 3. Girdileri indir ---
    open("/kaggle/working/ses.m4a", "wb").write(requests.get(job["audioUrl"], timeout=120).content)
    open("/kaggle/working/ref.jpg", "wb").write(requests.get(job["referenceImageUrl"], timeout=120).content)
    subprocess.run("ffmpeg -y -loglevel error -i /kaggle/working/ses.m4a -ac 1 -ar 16000 /kaggle/working/ses.wav",
                   shell=True, check=True)

    # --- 4. SadTalker (tam kare, sabit baş, GFPGAN iyileştirme) ---
    subprocess.run(
        "python inference.py --driven_audio /kaggle/working/ses.wav --source_image /kaggle/working/ref.jpg "
        "--result_dir /kaggle/working/out --still --preprocess full --enhancer gfpgan --size 512",
        shell=True, check=True)
    import glob
    result = sorted(glob.glob("/kaggle/working/out/**/*.mp4", recursive=True), key=os.path.getmtime)[-1]

    # --- 5. 25 fps dikey mp4'e normalize et (panel montajda pencereye kırpar) ---
    subprocess.run(
        f'ffmpeg -y -loglevel error -i "{result}" -i /kaggle/working/ses.wav '
        '-vf "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=25,format=yuv420p" '
        '-c:v libx264 -preset veryfast -crf 20 -c:a aac -b:a 128k -shortest -movflags +faststart /kaggle/working/spiker.mp4',
        shell=True, check=True)

    # --- 6. Panele yükle ---
    with open("/kaggle/working/spiker.mp4", "rb") as fh:
        up = requests.post(f"{PANEL}/api/bulletin-jobs/{job['id']}/upload", headers=HEADERS,
                           files={"video": ("spiker.mp4", fh, "video/mp4")}, timeout=600)
    print(up.status_code, up.text)
    up.raise_for_status()
except Exception as exc:          # noqa: BLE001
    report_error(exc)
    raise
```

Notlar:

- `--preprocess full` referans görselin tamamını kullanır (omuzlar dahil); yalnızca yüz istenirse `crop`. `--still` baş hareketini azaltır,
  spiker görünümü için uygundur. `--size 512` T4'te 45 sn ses için yaklaşık 4-8 dk; süre sıkışırsa `--size 256` ve `--enhancer` kaldır.
- Referans görsel 9:16'ya yakınsa kırpma daha az kayıp verir; panel montajda 1010x1340 pencereye ve 300x400 PiP kutusuna `scale+crop` uygular.
- EchoMimicV2 alternatifi (referans görsel + el/beden pozu, daha doğal): kurulumu ağırdır (~10 GB ağırlık), T4'te 45 sn için 15-25 dk sürebilir;
  yedeğe geçiş saatine yetişmeyebilir. Denenecekse `deadlineAt`'i kontrol edip süre yetmeyecekse `error` bildirip çıkmak daha iyidir.
- Panel videoyu ses uzunluğuyla eşler: 3 sn'den fazla fark varsa uyarı loglar, montajda kırpar/son kareyi uzatır.
- Aynı gün birden çok çalıştırma zararsızdır: iş yoksa not defteri "Bugün iş yok" ile çıkar; geç gelen video kullanılmaz.
