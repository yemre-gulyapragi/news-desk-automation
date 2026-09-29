import { istanbulNowMinutes } from "@/lib/hours";

const TZ = "Europe/Istanbul";

const MONTHS_TR = [
  "Ocak",
  "Şubat",
  "Mart",
  "Nisan",
  "Mayıs",
  "Haziran",
  "Temmuz",
  "Ağustos",
  "Eylül",
  "Ekim",
  "Kasım",
  "Aralık",
];

function istanbulParts(now: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute") };
}

/** İstanbul saatine göre YYYY-MM-DD. */
export function istanbulDate(now = new Date()): string {
  const { year, month, day } = istanbulParts(now);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** "2026-09-25" → "25 Eylül". */
export function turkishLongDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const month = MONTHS_TR[Number(match[2]) - 1] || "";
  return `${Number(match[3])} ${month}`.trim();
}

/** YYYY-MM-DD'nin bir gün öncesi. */
export function previousDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  utc.setUTCDate(utc.getUTCDate() - 1);
  return utc.toISOString().slice(0, 10);
}

/** YYYY-MM-DD'nin bir gün sonrası. */
export function nextDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  utc.setUTCDate(utc.getUTCDate() + 1);
  return utc.toISOString().slice(0, 10);
}

/** İstanbul saat dilimine göre bir günün UTC başlangıç ve bitişi. */
export function istanbulDayRange(date: string): { start: Date; end: Date } {
  const [y, m, d] = date.split("-").map(Number);
  // Türkiye 2016'dan beri sabit UTC+3.
  const start = new Date(Date.UTC(y, m - 1, d, -3, 0, 0, 0));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

/** "19:00" → dakika. Geçersizse null. */
export function minutesOf(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  if (Number.isNaN(minutes) || minutes < 0 || minutes >= 24 * 60) return null;
  return minutes;
}

export function nowMinutes(now = new Date()) {
  return istanbulNowMinutes(now);
}

/** Bugünün İstanbul tarihinde, verilen saat için UTC Date. */
export function istanbulDateTime(date: string, minutes: number): Date {
  const { start } = istanbulDayRange(date);
  return new Date(start.getTime() + minutes * 60 * 1000);
}

export function formatIstanbulTime(value: Date | string | null | undefined) {
  if (!value) return "";
  return new Intl.DateTimeFormat("tr-TR", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}
