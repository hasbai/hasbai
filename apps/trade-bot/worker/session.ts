export type MarketSession = 'RTH' | 'PRE' | 'POST' | 'OVERNIGHT';

const etFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const displayFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDisplayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = displayFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    displayFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function getParts(formatter: Intl.DateTimeFormat, tsMs: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(tsMs))) {
    if (part.type !== 'literal') out[part.type] = part.value;
  }
  return out;
}

function normalizeHour(raw: string | undefined): number {
  const h = Number(raw ?? '0');
  return Number.isFinite(h) ? h % 24 : 0;
}

function formatMonthDayHourMinute(formatter: Intl.DateTimeFormat, tsMs: number): string {
  const p = getParts(formatter, tsMs);
  const hh = String(normalizeHour(p.hour)).padStart(2, '0');
  const mm = String(Number(p.minute ?? '0')).padStart(2, '0');
  return `${p.month}-${p.day} ${hh}:${mm}`;
}

export function getEtClock(tsMs: number): { weekday: string; hour: number; minute: number; minutesOfDay: number } {
  const p = getParts(etFormatter, tsMs);
  const hour = normalizeHour(p.hour);
  const minute = Number(p.minute ?? '0');
  return {
    weekday: p.weekday ?? '',
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

export function getEtDate(tsMs: number): string {
  const p = getParts(etFormatter, tsMs);
  return `${p.year}-${p.month}-${p.day}`;
}

export function classifySession(tsMs: number): MarketSession {
  const { minutesOfDay } = getEtClock(tsMs);
  if (minutesOfDay >= 9 * 60 + 30 && minutesOfDay < 16 * 60) return 'RTH';
  if (minutesOfDay >= 4 * 60 && minutesOfDay < 9 * 60 + 30) return 'PRE';
  if (minutesOfDay >= 16 * 60 && minutesOfDay < 20 * 60) return 'POST';
  return 'OVERNIGHT';
}

export function sessionLabelZh(session: MarketSession): string {
  switch (session) {
    case 'RTH': return '常规盘';
    case 'PRE': return '盘前';
    case 'POST': return '盘后';
    case 'OVERNIGHT': return '夜盘';
  }
}

/**
 * 24x5 consolidated market runs Sun 20:00 ET through Fri 20:00 ET.
 * Uses a 5-minute buffer on each side (closed Fri 20:05 ET – Sun 19:55 ET).
 */
export function isMarketOpen24x5(tsMs: number): boolean {
  const { weekday, minutesOfDay } = getEtClock(tsMs);
  if (weekday === 'Sat') return false;
  if (weekday === 'Fri' && minutesOfDay >= 20 * 60 + 5) return false;
  if (weekday === 'Sun' && minutesOfDay < 19 * 60 + 55) return false;
  return true;
}

function timezoneLabel(timeZone: string): string {
  if (timeZone === 'Asia/Shanghai') return 'BJT';
  if (timeZone === 'America/New_York') return 'ET';
  if (timeZone === 'UTC') return 'UTC';
  return timeZone;
}

export function formatDualTime(tsMs: number, displayTz = 'Asia/Shanghai'): string {
  const etStr = formatMonthDayHourMinute(etFormatter, tsMs);
  if (displayTz === 'America/New_York') return `${etStr} ET`;
  const dispStr = formatMonthDayHourMinute(getDisplayFormatter(displayTz), tsMs);
  return `${dispStr} ${timezoneLabel(displayTz)} (${etStr} ET)`;
}

export function utcDateOffset(nowMs: number, deltaDays: number): string {
  const target = new Date(nowMs + deltaDays * 86_400_000);
  return target.toISOString().slice(0, 10);
}
