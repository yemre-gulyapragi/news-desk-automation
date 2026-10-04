/**
 * Kaggle not defterinin kodu (scripts/kaggle-anchor-notebook.md ile aynı). API ile başlatılan çalıştırmalarda
 * Kaggle gizli değerleri (Secrets) okunamadığı için panel adresi ve iş anahtarı her başlatmada koda gömülür.
 */
const CODE = String.raw`# --- 1. Kurulum (~3-4 dk) ---
import os, re, subprocess, glob, importlib.util, time
os.environ["TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD"] = "1"
def sh(cmd):
    subprocess.run(cmd, shell=True, check=True)

os.makedirs("/kaggle/temp", exist_ok=True)
os.chdir("/kaggle/temp")
sh("rm -rf SadTalker && git clone -q https://github.com/OpenTalker/SadTalker.git")
os.chdir("/kaggle/temp/SadTalker")
sh("pip install -q yacs pydub kornia safetensors imageio-ffmpeg facexlib addict lmdb yapf future")
sh("pip install -q --no-deps --no-build-isolation basicsr==1.4.2")
sh("pip install -q --no-deps gfpgan")
sh("sed -i 's/wget /wget -q /g' scripts/download_models.sh && bash scripts/download_models.sh")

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
    new = new.replace("predictions.append(out['prediction'])", "predictions.append(out['prediction'].cpu())")
    if new != text:
        open(path, "w").write(new)
print("KURULUM TAMAM")

# --- 2. Panelden iş al (ağ kesilirse tekrar dener) ---
import requests
PANEL = "__PANEL_URL__"
HEADERS = {"Authorization": "Bearer __JOB_TOKEN__"}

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
for attempt in range(25):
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
        except Exception as first:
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
    except Exception as exc:
        print(role, "hata:", exc)
        report_error(role, exc)
print("BİTTİ")
`;

/** Not defteri (.ipynb) içeriği: panel adresi ve iş anahtarı gömülü tek kod hücresi. */
export function buildKaggleNotebook(panelUrl: string, jobToken: string) {
  const code = CODE.replace("__PANEL_URL__", panelUrl.replace(/\/$/, "")).replace("__JOB_TOKEN__", jobToken);
  const lines = code.split("\n").map((line, index, all) => (index < all.length - 1 ? `${line}\n` : line));
  return JSON.stringify(
    {
      cells: [{ cell_type: "code", execution_count: null, metadata: {}, outputs: [], source: lines }],
      metadata: {
        kernelspec: { display_name: "Python 3", language: "python", name: "python3" },
        language_info: { name: "python" },
      },
      nbformat: 4,
      nbformat_minor: 4,
    },
    null,
    1,
  );
}
