"""
Yerel projeyi canlı sunucuya (panel.example.com) çıkarır.

Kullanım (proje kökünde):
  python scripts/deploy.py --check      # sadece farkları listele, hiçbir şey değiştirme
  python scripts/deploy.py              # farklı/eksik dosyaları yükle, build al, pm2 restart
  python scripts/deploy.py --no-build   # sadece dosyaları yükle (public/brand gibi statik işler için)

Gerekli: `pip install paramiko` ve VDS_PASS (sunucu root parolası) veya VDS_KEY (özel anahtar dosyası).
  PowerShell:  $env:VDS_PASS = '...'; python scripts/deploy.py --check
  Anahtarla:   $env:VDS_KEY = "$env:USERPROFILE/.ssh/otomasyon_vds"; python scripts/deploy.py --check
  (VDS_KEY verilmezse ~/.ssh/otomasyon_vds varsa otomatik kullanılır.)

Neyi kıyaslar: app/, components/, lib/, scripts/, prisma/schema.prisma, public/brand/,
package.json, instrumentation.ts, next.config.ts, tsconfig.json, postcss.config.mjs, eslint.config.mjs, vercel.json.
.env, public/uploads, node_modules, .next ve dev.db'ye dokunmaz.

prisma/schema.prisma değişmişse otomatik `prisma db push` + `prisma generate`,
package.json değişmişse lock ile birlikte gönderip otomatik `npm install` çalıştırır.
"""

import argparse
import hashlib
import os
import shlex
import sys
from pathlib import Path

try:
    import paramiko
except ImportError:  # pragma: no cover
    print("paramiko yok: pip install paramiko")
    sys.exit(1)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

HOST = os.environ.get("VDS_HOST", "YOUR.SERVER.IP")
USER = os.environ.get("VDS_USER", "root")
REMOTE = os.environ.get("VDS_REMOTE", "/var/www/otomasyon")
PM2_APP = os.environ.get("VDS_PM2_APP", "yayin-masasi")
HEALTH_URL = os.environ.get("VDS_HEALTH_URL", "https://panel.example.com/")

ROOT = Path(__file__).resolve().parent.parent

INCLUDE = [
    "app",
    "components",
    "lib",
    "scripts",
    "public/brand",
    "prisma/schema.prisma",
    "package.json",
    "instrumentation.ts",
    "next.config.ts",
    "tsconfig.json",
    "postcss.config.mjs",
    "eslint.config.mjs",
    "vercel.json",
]
SKIP_SUFFIXES = {".db", ".db-journal", ".log"}
SKIP_NAMES = {".gitkeep", "_story-layout.json"}

TRIGGER_DB_PUSH = {"prisma/schema.prisma"}
TRIGGER_INSTALL = {"package.json"}
# Sunucudaki npm install lock dosyasını yeniden yazar; o yüzden lock kıyaslanmaz,
# sadece package.json değiştiğinde yanında gönderilir.
COMPANIONS = {"package.json": ["package-lock.json"]}


def local_files():
    files = []
    for base in INCLUDE:
        p = ROOT / base
        if p.is_file():
            files.append(p)
        elif p.is_dir():
            for f in sorted(p.rglob("*")):
                if f.is_file() and f.suffix not in SKIP_SUFFIXES and f.name not in SKIP_NAMES:
                    files.append(f)
    return files


def rel_of(path: Path) -> str:
    return str(path.relative_to(ROOT)).replace("\\", "/")


def md5(path: Path) -> str:
    h = hashlib.md5()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def run(client, cmd, timeout=1800, stream=False):
    stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout, get_pty=stream)
    if stream:
        out_chunks = []
        for line in iter(stdout.readline, ""):
            print(line, end="")
            out_chunks.append(line)
        code = stdout.channel.recv_exit_status()
        return code, "".join(out_chunks), ""
    out = stdout.read().decode("utf-8", "replace")
    err = stderr.read().decode("utf-8", "replace")
    code = stdout.channel.recv_exit_status()
    return code, out, err


def remote_hashes(client, rels):
    quoted = " ".join(shlex.quote(r) for r in rels)
    cmd = (
        f"cd {shlex.quote(REMOTE)} && for f in {quoted}; do "
        "if [ -f \"$f\" ]; then printf '%s  %s\\n' \"$(md5sum \"$f\" | cut -d' ' -f1)\" \"$f\"; "
        "else printf 'MISSING  %s\\n' \"$f\"; fi; done"
    )
    code, out, err = run(client, cmd, timeout=300)
    if code != 0:
        raise RuntimeError(f"md5sum başarısız: {err.strip()}")
    result = {}
    for line in out.splitlines():
        parts = line.split("  ", 1)
        if len(parts) == 2:
            result[parts[1]] = parts[0]
    return result


def remote_extras(client, local_set):
    dirs = " ".join(shlex.quote(b) for b in INCLUDE if (ROOT / b).is_dir())
    code, out, _ = run(client, f"cd {shlex.quote(REMOTE)} && find {dirs} -type f 2>/dev/null | sort", timeout=120)
    extras = []
    for line in out.splitlines():
        line = line.strip()
        if not line or line in local_set:
            continue
        if Path(line).suffix in SKIP_SUFFIXES or Path(line).name in SKIP_NAMES:
            continue
        extras.append(line)
    return extras


def ensure_remote_dir(sftp, remote_dir: str):
    parts = remote_dir.strip("/").split("/")
    current = ""
    for part in parts:
        current += "/" + part
        try:
            sftp.stat(current)
        except FileNotFoundError:
            sftp.mkdir(current)


def main():
    ap = argparse.ArgumentParser(description="Canlı sunucuya deploy")
    ap.add_argument("--check", action="store_true", help="sadece farkları göster")
    ap.add_argument("--no-build", action="store_true", help="dosyaları yükle ama build/restart yapma")
    ap.add_argument("--force-build", action="store_true", help="fark olmasa da build + restart")
    args = ap.parse_args()

    password = os.environ.get("VDS_PASS", "")
    key_file = os.environ.get("VDS_KEY", "") or str(Path.home() / ".ssh" / "otomasyon_vds")
    use_key = os.path.isfile(key_file)
    if not password and not use_key:
        print("VDS_PASS boş ve anahtar yok. PowerShell: $env:VDS_PASS = '...'  veya  $env:VDS_KEY = 'anahtar yolu'")
        sys.exit(1)

    files = local_files()
    rels = [rel_of(f) for f in files]
    local_set = set(rels)

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    if use_key:
        try:
            client.connect(HOST, username=USER, key_filename=key_file, timeout=20, allow_agent=False, look_for_keys=False)
        except paramiko.AuthenticationException:
            if not password:
                print(f"Anahtar kabul edilmedi ({key_file}). Önce açık anahtarı sunucuya ekle veya VDS_PASS ver.")
                sys.exit(1)
            client.connect(HOST, username=USER, password=password, timeout=20, allow_agent=False, look_for_keys=False)
    else:
        client.connect(HOST, username=USER, password=password, timeout=20, allow_agent=False, look_for_keys=False)

    print(f"Sunucu: {USER}@{HOST}:{REMOTE}")
    print("Karşılaştırılıyor...")
    remote = remote_hashes(client, rels)

    changed, missing, same = [], [], 0
    for f, rel in zip(files, rels):
        r = remote.get(rel)
        if r is None or r == "MISSING":
            missing.append(rel)
        elif r != md5(f):
            changed.append(rel)
        else:
            same += 1

    extras = remote_extras(client, local_set)

    for rel in changed:
        print("  DEĞİŞTİ  ", rel)
    for rel in missing:
        print("  EKSİK    ", rel)
    for rel in extras:
        print("  CANLIDA FAZLA (yerelde yok, dokunulmaz)", rel)
    print(f"\naynı={same}  değişti={len(changed)}  eksik={len(missing)}  canlıda fazla={len(extras)}")

    to_upload = changed + missing
    if args.check:
        client.close()
        sys.exit(1 if to_upload else 0)

    if not to_upload and not args.force_build:
        print("Canlı zaten güncel. (Yine de build istersen: --force-build)")
        client.close()
        return

    for rel in list(to_upload):
        for extra in COMPANIONS.get(rel, []):
            if (ROOT / extra).exists() and extra not in to_upload:
                to_upload.append(extra)

    sftp = client.open_sftp()
    for rel in to_upload:
        remote_path = f"{REMOTE}/{rel}"
        ensure_remote_dir(sftp, str(Path(remote_path).parent).replace("\\", "/"))
        sftp.put(str(ROOT / rel), remote_path)
        print("  YÜKLENDİ ", rel)
    sftp.close()

    if args.no_build:
        print("\n--no-build: build ve restart atlandı.")
        client.close()
        return

    need_install = bool(TRIGGER_INSTALL & set(to_upload))
    need_db_push = bool(TRIGGER_DB_PUSH & set(to_upload))
    code_changed = any(not r.startswith("public/") and not r.startswith("scripts/") for r in to_upload) or args.force_build

    steps = ["set -e", f"cd {shlex.quote(REMOTE)}", "export NODE_OPTIONS=--max-old-space-size=3072"]
    if need_install:
        steps += ["echo '=== NPM INSTALL ==='", "npm install --no-audit --no-fund 2>&1 | tail -n 5"]
    if need_db_push:
        steps += ["echo '=== PRISMA ==='", "npx prisma db push --skip-generate", "npx prisma generate 2>&1 | tail -n 3"]
    if code_changed:
        steps += ["echo '=== BUILD ==='", "npm run build 2>&1 | tail -n 25"]
    steps += [
        "echo '=== RESTART ==='",
        f"pm2 restart {shlex.quote(PM2_APP)} --update-env >/dev/null",
        "sleep 6",
        f"pm2 describe {shlex.quote(PM2_APP)} | grep -E 'status|restarts|uptime' || true",
        "echo '=== HEALTH ==='",
        f"curl -s -o /dev/null -w 'panel %{{http_code}}\\n' {shlex.quote(HEALTH_URL)}",
        "echo DONE",
    ]

    print("\nSunucuda çalışıyor...")
    code, _, err = run(client, "\n".join(steps), timeout=1800, stream=True)
    if err.strip():
        print("STDERR", err[-3000:])
    client.close()
    if code != 0:
        print(f"\nHATA: sunucu adımı {code} ile bitti.")
        sys.exit(code)
    print("\nDeploy tamam.")


if __name__ == "__main__":
    main()
