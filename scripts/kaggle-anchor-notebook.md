# Günün spikeri: Kaggle GPU not defteri (SadTalker)

Bülten TV haberi tarzındadır: bülteni bir gün kadın, ertesi gün erkek spiker okur (tarihin gün numarasına göre). Spiker
her haberin ilk cümlesini kamerada okur, ikinci cümlede haberin kendi videosu/fotoğrafı tam ekran gelir. Ekranda spiker
adı ve yapay zeka ibaresi yoktur; yapay zeka notu yalnızca paylaşım metnindedir.

Panel her gün hazırlık saatinde (yayın − `bulletinPrepareMinutes`; 19:00 yayın ve 105 dk ile **17:15**) sesi üretir ve
günün spikeri için **yalnızca kamerada okuduğu parçaları** içeren kısa bir ses çıkarır (~30 sn). Bülten `avatar_pending`
durumunda iş kuyruğuna girer ve panel Kaggle not defterini başlatır. Not defteri işi çeker, referans fotoğraf + kamera sesiyle SadTalker'da
konuşan video üretir ve panele yükler. Bir işte normalde tek görev (günün rolü) bulunur; kod listeyi döngüyle işler.

Yedeğe geçiş saatine (yayın − `bulletinFallbackMinutes`, varsayılan 18:30) kadar video gelmezse kamera parçalarında haber
görüntüsü gösterilir; ses değişmez. Geç gelen video saklanır ama kullanılmaz. Not defteri hata bildirirse ve yedeğe geçiş
saatine vakit varsa panel rolü beklemede tutar; not defteri yeniden çalışınca aynı işi alır.

Ücretli alternatif: Yapay zeka API → Akşam bülteni → Motor = **D-ID**. Bu durumda Kaggle gerekmez; panel aynı fotoğraf ve
kamera sesini D-ID Talks API'ye kendisi gönderir.

## 1. Panel tarafı

1. Yapay zeka API → Akşam bülteni → Spiker: **Günlük sırayla**, Motor: **Kaggle GPU**.
2. Aynı kartta **Kaggle iş anahtarı → Anahtar üret**; anahtar bir kez gösterilir, kopyala.
3. Bülten → **Spikerler** kartına kadın ve erkek spiker fotoğrafını yükle (dikey 9:16, 1080x1920, göğüsten yukarı,
   kameraya bakan, ağzı kapalı, yazısız). Panel görseli 1080x1920'ye getirir.
4. `NEXT_PUBLIC_APP_URL` genel HTTPS olmalı (Kaggle bu adrese istek atar). Kart "Motor hazır" demeli.

## 2. HTTP API (Authorization: Bearer <anahtar>)

| İstek | Açıklama |
| --- | --- |
| `GET /api/bulletin-jobs` | `{ jobs: [{ id, date, deadlineAt, tasks: [{ role, audioUrl, audioDuration, referenceImageUrl }] }] }` |
| `POST /api/bulletin-jobs` `{ "action": "claim", "id": "...", "message": "T4" }` | İş alındı bilgisi |
| `POST /api/bulletin-jobs` `{ "action": "error", "id": "...", "role": "male", "message": "..." }` | Hata; yedeğe geçişe vakit varsa rol beklemede kalır (`retry: true`), yoksa başarısız sayılır |
| `POST /api/bulletin-jobs/<id>/upload?role=female` | multipart alanı `video` (mp4) veya ham `video/mp4`; yanıt `{ ok, used }` |

- `role`: `female` veya `male`. Bir işte yalnızca videosu beklenen roller `tasks` içinde gelir.
- `audioUrl` herkese açık m4a (48 kHz aac); `referenceImageUrl` 1080x1920 jpg. `deadlineAt` UTC ISO: bu saatten önce yükle.
- Video sesin uzunluğunda olmalı (panel videoyu bu sesin zaman çizelgesine göre keser). Ses gömülü olabilir; panel
  kullanmaz.

## 3. Kaggle not defteri ayarları

- Accelerator: **GPU T4 x2** (Kaggle tek T4 sunmaz; SadTalker birini kullanır). Internet: **On** (telefon doğrulaması
  gerekir). Persistence: gerekmez. Environment: "Pin to original environment".
- Add-ons → Secrets: `PANEL_URL` (`https://panel.example.com`), `JOB_TOKEN` (panelden kopyalanan anahtar). İkisinin
  yanındaki kutu işaretli olmalı. (Elle çalıştırma için; panelin başlattığı çalıştırmada değerler koda gömülür.)
- **Başlatma panelden** (Kaggle'ın zamanlayıcısında saat seçilemiyor): bülten spiker beklemeye geçtiği anda (hazırlık
  17:15, ses hazır ~17:18) panel `kaggle kernels push` ile not defterinin yeni sürümünü çalıştırır
  ([lib/bulletin/avatar/kaggle-trigger.ts](../lib/bulletin/avatar/kaggle-trigger.ts)). Not defteri hata bildirir ve
  yedek saatine vakit varsa bir kez daha başlatılır. Başlatılamazsa Telegram'a uyarı gider.
- Sunucu kurulumu (bir kez): `pip install kaggle`; `/root/.kaggle/access_token` içine Kaggle API anahtarı (Kaggle →
  Settings → API → Create New Token, `KGAT_...`); `kaggle kernels pull yunusemreglyapra/notebook87c29d4459 -p
  /root/kaggle-spiker -m` (kernel-metadata.json: `enable_gpu`, `enable_internet`, `machine_shape: NvidiaTeslaT4`).
- Zamanlama: kurulum ~4 dk; 30 sn kamera sesi için T4'te üretim ~25 dk. 28 Eylül: başlatma 17:18, video 17:48; 18:30
  yedek saatine ~40 dk pay. Haftalık GPU kotası (30 saat) günde ~35 dk kullanımla rahat yeter.

Ölçülen (27 Eyl 2026, T4, 30 sn ses, 512): `--batch_size 2` ve `4` aynı hızda (~2,7 sn/iterasyon); `8` ekran kartı
belleğini aşar (CUDA OOM). `--enhancer gfpgan` tüm kareleri RAM'de tutup Kaggle oturumunu düşürür (exit 137) ve 13 dk
ekler; kullanılmaz.

29 Eyl - 3 Ekim: kamera sesi 30-37 sn olan günler başarılı, 44,7 / 54,1 / 83,6 sn olan günler kare çiziminin sonunda
çöktü. SadTalker çizdiği kareleri ekran kartında biriktirir (512'de kare başına ~3 MB); kod bu yüzden kareleri RAM'e
alır. Sesin uzaması Gemini'nin bazı cümleleri tekrar okumasındandı; panel artık bu parçaları yeniden üretiyor.

## 4. Not defteri (tek hücre, Python)

```python
# --- 1. Kurulum (~3-4 dk) ---
import os, re, subprocess, glob, importlib.util, time
os.environ["TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD"] = "1"   # torch 2.6+: eski .pth.tar kontrol noktaları
def sh(cmd):
    subprocess.run(cmd, shell=True, check=True)

# Kod ve modeller /kaggle/temp'te: /kaggle/working her çalıştırmada çıktı olarak saklanır (~2 GB olurdu)
os.makedirs("/kaggle/temp", exist_ok=True)
os.chdir("/kaggle/temp")
sh("rm -rf SadTalker && git clone -q https://github.com/OpenTalker/SadTalker.git")
os.chdir("/kaggle/temp/SadTalker")
# requirements.txt eski sürümlere sabit (numpy 1.23 vb.), Python 3.12'de kurulmaz; yalnızca eksikler kurulur
sh("pip install -q yacs pydub kornia safetensors imageio-ffmpeg facexlib addict lmdb yapf future")
sh("pip install -q --no-deps --no-build-isolation basicsr==1.4.2")   # setup.py torch ister
sh("pip install -q --no-deps gfpgan")
sh("sed -i 's/wget /wget -q /g' scripts/download_models.sh && bash scripts/download_models.sh")

# Yeni torchvision / numpy / librosa ile uyumluluk
deg = os.path.join(os.path.dirname(importlib.util.find_spec("basicsr").origin), "data", "degradations.py")
text = open(deg).read()
open(deg, "w").write(text.replace("torchvision.transforms.functional_tensor", "torchvision.transforms.functional"))

ALIASES = {"float": "np.float64", "int": "np.int64", "bool": "np.bool_", "complex": "np.complex128", "object": "object", "str": "str"}
for path in glob.glob("src/**/*.py", recursive=True) + glob.glob("*.py"):
    text = open(path).read()
    new = re.sub(r"np\.(float|int|bool|complex|object|str)(?!\w)", lambda m: ALIASES[m.group(1)], text)
    new = new.replace("np.VisibleDeprecationWarning", "DeprecationWarning")
    new = new.replace("librosa.filters.mel(hp.sample_rate, hp.n_fft,", "librosa.filters.mel(sr=hp.sample_rate, n_fft=hp.n_fft,")
    new = new.replace("np.array([w0, h0, s, t[0], t[1]])", "np.array([w0, h0, s, float(np.ravel(t)[0]), float(np.ravel(t)[1])])")
    # Kareler GPU'da birikirse ~40 sn üstü seste ekran kartı belleği taşar; RAM'de tutulur
    new = new.replace("predictions.append(out['prediction'])", "predictions.append(out['prediction'].cpu())")
    if new != text:
        open(path, "w").write(new)
print("KURULUM TAMAM")

# --- 2. Panelden iş al (ağ kesilirse tekrar dener) ---
import requests
from kaggle_secrets import UserSecretsClient
secrets = UserSecretsClient()
PANEL = secrets.get_secret("PANEL_URL").strip().rstrip("/")
HEADERS = {"Authorization": f"Bearer {secrets.get_secret('JOB_TOKEN').strip()}"}

def call(method, url, **kw):
    timeout = kw.pop("timeout", 60)
    for attempt in range(5):
        try:
            r = requests.request(method, url, headers=HEADERS, timeout=timeout, **kw)
            r.raise_for_status()
            return r
        except Exception as exc:
            print("ağ hatası, tekrar deneniyor:", attempt + 1, type(exc).__name__)
            time.sleep(20)
    raise RuntimeError(f"panel yanıt vermedi: {url}")

job = None
for attempt in range(25):                      # 25 dk boyunca dakikada bir bak
    try:
        jobs = call("GET", f"{PANEL}/api/bulletin-jobs", timeout=30).json().get("jobs", [])
    except Exception as exc:
        jobs = []
        print("kuyruk okunamadı:", exc)
    if jobs:
        job = jobs[0]
        break
    print("iş yok, bekleniyor…", attempt + 1)
    time.sleep(60)

if job:
    print("iş:", job["id"], job["date"], "son:", job["deadlineAt"], [t["role"] for t in job["tasks"]])
    call("POST", f"{PANEL}/api/bulletin-jobs", json={"action": "claim", "id": job["id"], "message": "Kaggle T4 / SadTalker"}, timeout=30)
else:
    print("Bugün iş yok.")

def report_error(role, msg):
    try:
        call("POST", f"{PANEL}/api/bulletin-jobs", json={"action": "error", "id": job["id"], "role": role, "message": str(msg)[:500]}, timeout=30)
    except Exception:
        pass

# tam kare (omuzlar ve stüdyo korunur), sakin baş; enhancer yok (RAM), batch 4 (GPU belleği).
# Hata olursa panele SadTalker'ın son satırları gider ("exit status 1" yerine asıl sebep).
def render(work, size):
    cmd = f"python inference.py --driven_audio {work}/ses.wav --source_image {work}/ref.jpg --result_dir {work}/out --still --preprocess full --size {size} --batch_size 4"
    p = subprocess.run(cmd, shell=True, capture_output=True, text=True, errors="replace")
    print((p.stdout or "")[-1500:])
    if p.returncode != 0:
        tail = " | ".join(line.strip() for line in (p.stderr or p.stdout or "").strip().splitlines()[-6:])
        raise RuntimeError(f"SadTalker {size}: {tail[-230:]}")

# --- 3. Her spiker için: indir → SadTalker → 1080x1920 → yükle ---
VF = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=25,format=yuv420p"
for task in (job["tasks"] if job else []):
    role = task["role"]
    work = f"/kaggle/working/{role}"
    os.makedirs(work, exist_ok=True)
    try:
        open(f"{work}/ses.m4a", "wb").write(call("GET", task["audioUrl"], timeout=120).content)
        open(f"{work}/ref.jpg", "wb").write(call("GET", task["referenceImageUrl"], timeout=120).content)
        sh(f"ffmpeg -y -loglevel error -i {work}/ses.m4a -ac 1 -ar 16000 {work}/ses.wav")
        try:
            render(work, 512)
        except Exception as first:           # 512 olmazsa 256 (~4 kat hızlı, yüz biraz yumuşak)
            print(role, first, "→ 256 deneniyor")
            sh(f"rm -rf {work}/out")
            try:
                render(work, 256)
            except Exception as second:
                raise RuntimeError(f"{first} || {second}")
        result = sorted(glob.glob(f"{work}/out/**/*.mp4", recursive=True), key=os.path.getmtime)[-1]
        sh(f'ffmpeg -y -loglevel error -i "{result}" -i {work}/ses.wav -vf "{VF}" -c:v libx264 -preset veryfast -crf 20 -c:a aac -b:a 128k -shortest -movflags +faststart {work}/spiker.mp4')
        video = open(f"{work}/spiker.mp4", "rb").read()
        up = call("POST", f"{PANEL}/api/bulletin-jobs/{job['id']}/upload?role={role}", files={"video": ("spiker.mp4", video, "video/mp4")}, timeout=600)
        print(role, "YÜKLENDİ", up.text)
    except Exception as exc:          # noqa: BLE001
        print(role, "hata:", exc)
        report_error(role, exc)       # diğer spiker yine denenir
print("BİTTİ")
```

Notlar:

- `--preprocess full` fotoğrafın tamamını kullanır, yüz animasyonu orijinal kadraja geri yerleşir; `--still` baş
  hareketini azaltır, spiker görünümü için uygundur. Süre sıkışırsa `--size 256` yaklaşık 4 kat hızlıdır ama yüz daha
  yumuşak çıkar.
- Fotoğraf 9:16 değilse panel yüklerken 1080x1920'ye kırpar; en iyi sonuç için ChatGPT'de doğrudan dikey 9:16 üret.
- Kırmızı çıktı her zaman hata değildir: pip ve wget ilerleme satırlarını Kaggle kırmızı gösterir. Gerçek hata
  `Traceback` ile başlar.
- Aynı gün birden çok çalıştırma zararsızdır: iş yoksa not defteri "Bugün iş yok" ile çıkar; geç gelen video kullanılmaz.
