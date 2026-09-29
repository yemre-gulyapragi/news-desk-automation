import { access, readFile, writeFile } from "fs/promises";
import path from "path";
import type { Workspace } from "@prisma/client";
import { buildKaggleNotebook } from "@/lib/bulletin/avatar/kaggle-notebook";
import { publicOrigin } from "@/lib/social-publish";
import { resolveBinary, run } from "@/lib/video";

/**
 * Kaggle not defterini panelden başlatır: `kaggle kernels push` not defterinin yeni sürümünü çalıştırır (GPU ve
 * internet not defteri ayarlarından). Kaggle'ın zamanlayıcısında saat seçilemediği için bülten spiker beklemeye
 * geçtiği anda çalıştırılır. API ile başlatılan çalıştırmada Kaggle Secrets okunamadığından panel adresi ve iş
 * anahtarı her seferinde koda gömülür.
 *
 * Sunucuda: /root/.kaggle/access_token (Kaggle API anahtarı) ve KAGGLE_KERNEL_DIR (varsayılan /root/kaggle-spiker)
 * içinde `kaggle kernels pull <kullanıcı>/<not defteri> -p . -m` ile alınmış kernel-metadata.json.
 */
const KERNEL_DIR = process.env.KAGGLE_KERNEL_DIR || "/root/kaggle-spiker";

export async function kaggleTriggerAvailable() {
  try {
    await access(path.join(KERNEL_DIR, "kernel-metadata.json"));
    return true;
  } catch {
    return false;
  }
}

export async function triggerKaggleRun(workspace: Pick<Workspace, "kaggleJobToken">): Promise<{ ok: boolean; message: string }> {
  if (!(await kaggleTriggerAvailable())) {
    return { ok: false, message: `Kaggle otomatik başlatma kurulu değil (${KERNEL_DIR}/kernel-metadata.json yok).` };
  }
  if (!workspace.kaggleJobToken.trim()) return { ok: false, message: "Kaggle iş anahtarı yok." };
  try {
    const meta = JSON.parse(await readFile(path.join(KERNEL_DIR, "kernel-metadata.json"), "utf8")) as { code_file?: string };
    const codeFile = path.join(KERNEL_DIR, meta.code_file || "notebook.ipynb");
    await writeFile(codeFile, buildKaggleNotebook(publicOrigin(), workspace.kaggleJobToken.trim()), "utf8");
  } catch (error) {
    return { ok: false, message: `Kaggle not defteri hazırlanamadı: ${error instanceof Error ? error.message : String(error)}` };
  }
  const kaggle = await resolveBinary(["kaggle", "/usr/local/bin/kaggle"]);
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const out = await run(kaggle, ["kernels", "push", "-p", KERNEL_DIR], 180_000);
      const text = out.replace(/\s+/g, " ").trim();
      if (/successfully/i.test(text)) return { ok: true, message: text.slice(0, 300) };
      lastError = text.slice(0, 300) || "boş yanıt";
    } catch (error) {
      lastError = error instanceof Error ? error.message.slice(0, 300) : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 10_000 * (attempt + 1)));
  }
  return { ok: false, message: `Kaggle başlatılamadı: ${lastError}` };
}
