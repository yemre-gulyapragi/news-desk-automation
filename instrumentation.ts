/**
 * Sunucu başlarken çalışır (Next.js instrumentation).
 *
 * Sunucunun ağında giden TCP bağlantılarının bir kısmı (SYN paketleri) sağlayıcı tarafında düşüyor;
 * aynı bağlantı çekirdek tarafından tekrar denense de düşmeye devam ediyor, yeni bir bağlantı ise çoğunlukla
 * anında kuruluyor. Bu yüzden tüm `fetch` çağrıları için: kısa bağlanma zaman aşımı (4 sn) ve bağlanma
 * aşamasında hata olursa yeni bağlantıyla 3 kez tekrar. Yalnızca istek gönderilmeden önce oluşan hatalar
 * tekrarlanır; böylece POST istekleri (Telegram, Meta) çift gitmez.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { Agent, RetryAgent, setGlobalDispatcher } = await import("undici");
  const agent = new Agent({
    connect: { timeout: 4000 },
    headersTimeout: 120_000,
    bodyTimeout: 600_000,
  });
  setGlobalDispatcher(
    new RetryAgent(agent, {
      maxRetries: 3,
      minTimeout: 300,
      maxTimeout: 2000,
      timeoutFactor: 2,
      methods: ["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE", "POST", "PATCH"],
      statusCodes: [],
      errorCodes: ["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"],
    }),
  );
  console.log("[net] fetch: 4 sn bağlanma zaman aşımı, bağlanma hatasında 3 tekrar");
}
