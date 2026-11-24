const MINUTE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})Z$/;
const HOUR_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})Z$/;

const p2 = (n: number) => String(n).padStart(2, '0');
const p4 = (n: number) => String(n).padStart(4, '0');

export function minuteStamp(date: Date): string {
  return `${p4(date.getUTCFullYear())}-${p2(date.getUTCMonth() + 1)}-${p2(date.getUTCDate())}T${p2(date.getUTCHours())}:${p2(date.getUTCMinutes())}Z`;
}

export function hourStamp(date: Date): string {
  return `${p4(date.getUTCFullYear())}-${p2(date.getUTCMonth() + 1)}-${p2(date.getUTCDate())}T${p2(date.getUTCHours())}Z`;
}

function build(y: number, mo: number, d: number, h: number, mi: number): Date | null {
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi));
  date.setUTCFullYear(y);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  if (h > 23 || mi > 59) return null;
  return date;
}

export function parseMinuteStamp(s: string): Date | null {
  const m = MINUTE_RE.exec(s);
  if (!m) return null;
  return build(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!);
}

export function parseHourStamp(s: string): Date | null {
  const m = HOUR_RE.exec(s);
  if (!m) return null;
  return build(+m[1]!, +m[2]!, +m[3]!, +m[4]!, 0);
}

export function isMinuteStamp(s: unknown): s is string {
  return typeof s === 'string' && parseMinuteStamp(s) !== null;
}

export function isHourStamp(s: unknown): s is string {
  return typeof s === 'string' && parseHourStamp(s) !== null;
}
