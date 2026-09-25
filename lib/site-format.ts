const KAYNAK_SON = /\s*[-–—|:]\s*(BBC(\s+News)?(\s+Türkçe)?|AA|Anadolu Ajans[ıi]|Reuters|Associated Press|\bAP\b|DHA|İHA|IHA|CNN\s*Türk|NTV|TRT(\s*Haber)?|Habertürk|Sözcü|Hürriyet|Milliyet|Sky\s*News|The\s*Guardian)\s*$/i;

export function cleanSiteTitle(title: string, sourceName = "") {
  let text = title.replace(/\s+/g, " ").trim();
  text = text.replace(KAYNAK_SON, "");
  if (sourceName.trim()) {
    const escaped = sourceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`\\s*[-–—|:]\\s*${escaped}\\s*$`, "i"), "");
  }
  text = text.replace(/\s*\(\s*(BBC|AA|Reuters)[^)]*\)\s*$/i, "");
  return text.replace(/\s+/g, " ").trim();
}

export function formatSiteBody(body: string, sourceName = "", sourceUrl = "") {
  const paragraphs = body
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  let text = paragraphs.join("\n\n");
  if (sourceName && !/kaynak\s*:/i.test(text)) {
    text += `\n\nKaynak: ${sourceName}${sourceUrl ? ` — ${sourceUrl}` : ""}`;
  }
  return text;
}
