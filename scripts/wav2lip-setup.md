# Yedek spiker (Wav2Lip, CPU) kurulumu

Bülten Faz 2: bir kez hazırlanan baz spiker videosuna günün TTS sesi ile dudak senkronu yapılır.
GPU gerekmez; 4 GB RAM'li VDS'te çalışır (~2 GB tepe). Yüz tespiti yalnızca baz video hazırlanırken
bir kez koşar; günlük üretimde sadece Wav2Lip modeli çalışır (45 sn için CPU'da yaklaşık 3-8 dk).

Lisans notu: Wav2Lip kodu ve ağırlıkları araştırma / ticari olmayan kullanım için yayınlanmıştır.
Yayın amaçlı kullanım öncesi lisansı kontrol et.

## 1. Repo ve Python ortamı (VDS, Ubuntu/Debian)

```bash
sudo apt install -y python3-venv python3-dev ffmpeg libgl1 libglib2.0-0 fonts-dejavu-core
sudo mkdir -p /opt/Wav2Lip && sudo chown $USER /opt/Wav2Lip
git clone https://github.com/Rudrabha/Wav2Lip.git /opt/Wav2Lip
cd /opt/Wav2Lip
python3 -m venv .venv
. .venv/bin/activate
pip install --upgrade pip
# CPU torch (küçük wheel):
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
pip install numpy opencv-python-headless librosa scipy tqdm numba
```

`requirements.txt` eski sürümleri sabitler; yukarıdaki güncel paketler yeterlidir. `librosa` 0.10+ ile
`audio.py` içindeki `librosa.filters.mel(hp.sample_rate, ...)` çağrısı hata verirse dosyayı şöyle düzelt:

```python
# audio.py, _build_mel_basis()
return librosa.filters.mel(sr=hp.sample_rate, n_fft=hp.n_fft, n_mels=hp.num_mels, fmin=hp.fmin, fmax=hp.fmax)
```

## 2. Ağırlıklar

```bash
mkdir -p /opt/Wav2Lip/checkpoints
# Yüz tespiti (s3fd):
wget -O /opt/Wav2Lip/face_detection/detection/sfd/s3fd.pth \
  "https://www.adrianbulat.com/downloads/python-fan/s3fd-619a316812.pth"
# Wav2Lip GAN checkpoint (daha net dudak): resmi README'deki bağlantıdan indirip
# /opt/Wav2Lip/checkpoints/wav2lip_gan.pth olarak koy. (Alternatif: wav2lip.pth)
```

## 3. Panelin .env dosyası

```
WAV2LIP_DIR=/opt/Wav2Lip
WAV2LIP_PYTHON=/opt/Wav2Lip/.venv/bin/python
WAV2LIP_CHECKPOINT=/opt/Wav2Lip/checkpoints/wav2lip_gan.pth
WAV2LIP_TIMEOUT_MIN=35
WAV2LIP_THREADS=2
```

`pm2 restart yayin-masasi --update-env` ile yeniden başlat.

## 4. Baz spiker videosu

- 45-60 sn, dikey (9:16 tercih), tek kişi, yüz kameraya dönük, ağız kapalı veya hafif konuşur gibi,
  başın çerçeveden çıkmadığı sabit çekim. Ses gerekmez.
- Panel → Bülten → "Yedek spiker" kartından yükle ve "Hazırla"ya bas. Video 25 fps 720x1280'e
  normalize edilir, yüz kutuları `public/brand/anchor/<workspaceId>-secondary.mp4.faces.json`
  dosyasına yazılır (bir kez, birkaç dakika).
- Yapay zeka API sayfasında Spiker seçimi "Otomatik" ise baz video + kurulum hazır olduğunda
  bülten otomatik olarak erkek sesle (Edge `tr-TR-AhmetNeural`) ve spikerli üretilir.

## 5. Elle test

```bash
cd /opt/Wav2Lip && . .venv/bin/activate
ffmpeg -y -i /var/www/otomasyon/public/uploads/<bulten>.m4a -ac 1 -ar 16000 /tmp/ses.wav
python /var/www/otomasyon/scripts/wav2lip-anchor.py --wav2lip-dir /opt/Wav2Lip \
  --face /var/www/otomasyon/public/brand/anchor/<workspaceId>-secondary.mp4 \
  --faces-cache /var/www/otomasyon/public/brand/anchor/<workspaceId>-secondary.mp4.faces.json \
  --audio /tmp/ses.wav --checkpoint checkpoints/wav2lip_gan.pth --outfile /tmp/spiker.mp4 --threads 2
```

RAM sıkışırsa panelden değil, `.env`'e `WAV2LIP_RESIZE_FACTOR=2` ekle (baz video yarı çözünürlükte işlenir;
önbellek yeniden üretilir).
