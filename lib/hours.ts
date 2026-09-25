export function parsePublishHours(value: string): { start: number; end: number } | null {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  if ([start, end].some((item) => Number.isNaN(item) || item < 0 || item >= 24 * 60)) return null;
  return { start, end };
}

export function istanbulNowMinutes(now = new Date()): number {
  const parts = new Intl.DateTimeFormat("tr-TR", {
    timeZone: "Europe/Istanbul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === "hour")?.value || 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value || 0);
  return hour * 60 + minute;
}

export function withinPublishHours(value: string, now = new Date()): boolean {
  const window = parsePublishHours(value);
  if (!window) return true;
  const current = istanbulNowMinutes(now);
  if (window.start <= window.end) return current >= window.start && current <= window.end;
  return current >= window.start || current <= window.end;
}
