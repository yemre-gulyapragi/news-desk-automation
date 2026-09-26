# Günün spikeri: Kaggle GPU not defteri (SadTalker)

Bülten TV haberi tarzındadır: bülteni bir gün kadın, ertesi gün erkek spiker okur (tarihin gün numarasına göre). Spiker
her haberin ilk cümlesini kamerada okur, ikinci cümlede haberin kendi videosu/fotoğrafı tam ekran gelir. Ekranda spiker
adı ve yapay zeka ibaresi yoktur; yapay zeka notu yalnızca paylaşım metnindedir.

Panel her gün hazırlık saatinde (varsayılan 17:45) sesi üretir ve günün spikeri için **yalnızca kamerada okuduğu
parçaları** içeren kısa bir ses çıkarır (~20-30 sn). Bülten `avatar_pending` durumunda iş kuyruğuna girer. Zamanlanmış
Kaggle not defteri işi çeker, referans fotoğraf + kamera sesiyle SadTalker'da konuşan video üretir ve panele yükler.
Bir işte normalde tek görev (günün rolü) bulunur; kod listeyi döngüyle işler.

Yedeğe geçiş saatine (yayın − `bulletinFallbackMinutes`, varsayılan 18:30) kadar video gelmezse kamera parçalarında haber
görüntüsü gösterilir; ses değişmez. Geç gelen video saklanır ama kullanılmaz.

Ücretli alternatif: Ayarlar → Akşam bülteni → Motor = **D-ID**. Bu durumda Kaggle gerekmez; panel aynı fotoğraf ve
kamera sesini D-ID Talks API'ye kendisi gönderir.

## 1. Panel tarafı

1. Ayarlar → Akşam bülteni → Spiker: **Günlük sırayla**, Motor: **Kaggle GPU**.
2. Aynı kartta **Kaggle iş anahtarı → Anahtar üret**; anahtar bir kez gösterilir, kopyala.
3. Bülten → **Spikerler** kartına kadın ve erkek spiker fotoğrafını yükle (dikey 9:16, 1080x1920, göğüsten yukarı,
   kameraya bakan, ağzı kapalı, yazısız). Panel görseli 1080x1920'ye getirir.
4. `NEXT_PUBLIC_APP_URL` genel HTTPS olmalı (Kaggle bu adrese istek atar). Kart "Motor hazır" demeli.

## 2. HTTP API (Authorization: Bearer <anahtar>)

| İstek | Açıklama |
| --- | --- |
| `GET /api/bulletin-jobs` | `{ jobs: [{ id, date, deadlineAt, tasks: [{ role, audioUrl, audioDuration, referenceImageUrl }] }] }` |
| `POST /api/bulletin-jobs` `{ "action": "claim", "id": "...", "message": "T4" }` | İş alındı bilgisi |
| `POST /api/bulletin-jobs` `{ "action": "error", "id": "...", "role": "male", "message": "..." }` | Hata; `role` verilirse o spiker başarısız sayılır, diğeri beklenmeye devam eder |
| `POST /api/bulletin-jobs/<id>/upload?role=female` | multipart alanı `video` (mp4) veya ham `video/mp4`; yanıt `{ ok, used }` |

- `role`: `female` veya `male`. Bir işte yalnızca videosu beklenen roller `tasks` içinde gelir.
- `audioUrl` herkese açık m4a (48 kHz aac); `referenceImageUrl` 1080x1920 jpg. `deadlineAt` UTC ISO: bu saatten önce yükle.
- Video sesin uzunluğunda olmalı (panel videoyu bu sesin zaman çizelgesine göre keser). Ses gömülü olabilir; panel
  kullanmaz.

## 3. Kaggle not defteri ayarları

- Accelerator: **GPU T4 x1** (veya P100). Internet: **On**. Persistence gerekmez.
- Add-ons → Secrets: `PANEL_URL` (örn. `https://panel.example.com`), `JOB_TOKEN` (panelden kopyalanan anahtar).
- Schedule: günlük, **14:50 UTC** (= 17:50 İstanbul). Not defteri 25 dk boyunca iş bekler. Günün spikeri ~20-30 sn ses
  olduğundan T4'te üretim ~3-6 dk sürer; haftalık GPU kotası (~30 saat) rahat yeter.

## 4. Örnek not defteri (Python)

```python
# --- 1. Kurulum (her çalıştırmada ~3-4 dk) ---
import os, subprocess, glob
subprocess.run("git clone https://github.com/OpenTalker/SadTalker.git /kaggle/working/SadTalker", shell=True, check=True)
os.chdir("/kaggle/working/SadTalker")
subprocess.run("pip install -q -r requirements.txt", shell=True, check=True)
subprocess.run("pip install -q gfpgan", shell=True, check=True)
subprocess.run("bash scripts/download_models.sh", shell=True, check=True)   # checkpoints/ ve gfpgan/weights/

# --- 2. Panelden iş al ---
import time, requests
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

print("iş:", job["id"], job["date"], "son:", job["deadlineAt"], [t["role"] for t in job["tasks"]])
requests.post(f"{PANEL}/api/bulletin-jobs", headers=HEADERS,
              json={"action": "claim", "id": job["id"], "message": "Kaggle T4 / SadTalker"}, timeout=30)

def report_error(role, msg):
    requests.post(f"{PANEL}/api/bulletin-jobs", headers=HEADERS,
                  json={"action": "error", "id": job["id"], "role": role, "message": str(msg)[:500]}, timeout=30)

# --- 3. Her spiker için: indir → SadTalker → 1080x1920 → yükle ---
for task in job["tasks"]:
    role = task["role"]
    work = f"/kaggle/working/{role}"
    os.makedirs(work, exist_ok=True)
    try:
        open(f"{work}/ses.m4a", "wb").write(requests.get(task["audioUrl"], timeout=120).content)
        open(f"{work}/ref.jpg", "wb").write(requests.get(task["referenceImageUrl"], timeout=120).content)
        subprocess.run(f"ffmpeg -y -loglevel error -i {work}/ses.m4a -ac 1 -ar 16000 {work}/ses.wav", shell=True, check=True)

        # tam kare (omuzlar ve stüdyo korunur), sakin baş, GFPGAN yüz iyileştirme
        subprocess.run(
            f"python inference.py --driven_audio {work}/ses.wav --source_image {work}/ref.jpg "
            f"--result_dir {work}/out --still --preprocess full --enhancer gfpgan --size 512",
            shell=True, check=True)
        result = sorted(glob.glob(f"{work}/out/**/*.mp4", recursive=True), key=os.path.getmtime)[-1]

        subprocess.run(
            f'ffmpeg -y -loglevel error -i "{result}" -i {work}/ses.wav '
            '-vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=25,format=yuv420p" '
            '-c:v libx264 -preset veryfast -crf 20 -c:a aac -b:a 128k -shortest -movflags +faststart '
            f'{work}/spiker.mp4',
            shell=True, check=True)

        with open(f"{work}/spiker.mp4", "rb") as fh:
            up = requests.post(f"{PANEL}/api/bulletin-jobs/{job['id']}/upload?role={role}", headers=HEADERS,
                               files={"video": ("spiker.mp4", fh, "video/mp4")}, timeout=600)
        print(role, up.status_code, up.text)
        up.raise_for_status()
    except Exception as exc:          # noqa: BLE001
        print(role, "hata:", exc)
        report_error(role, exc)       # diğer spiker yine denenir
```

Notlar:

- `--preprocess full` fotoğrafın tamamını kullanır, yüz animasyonu orijinal kadraja geri yerleşir; `--still` baş
  hareketini azaltır, spiker görünümü için uygundur. `--size 512` T4'te 20 sn ses için ~2-4 dk; süre sıkışırsa
  `--size 256` ve `--enhancer` kaldır.
- Fotoğraf 9:16 değilse panel yüklerken 1080x1920'ye kırpar; en iyi sonuç için ChatGPT'de doğrudan dikey 9:16 üret.
- Aynı gün birden çok çalıştırma zararsızdır: iş yoksa not defteri "Bugün iş yok" ile çıkar; geç gelen video kullanılmaz.
