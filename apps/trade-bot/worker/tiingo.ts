export type Bar = {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type DailyBar = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type QuoteSnapshot = {
  ticker: string;
  timestamp: string;
  tngoLast: number | null;
  prevClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  lqSpread: number | null;
  lqBidPrice: number | null;
  lqAskPrice: number | null;
  lqBidSize: number | null;
  lqAskSize: number | null;
};

export class TiingoError extends Error {
  constructor(
    readonly code: 'http' | 'network' | 'timeout' | 'parse',
    readonly status?: number,
  ) {
    super(status ? `Tiingo 请求失败 (${status})` : `Tiingo 请求失败 (${code})`);
  }
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function authHeaders(apiKey: string): HeadersInit {
  return {
    Authorization: `Token ${apiKey}`,
    Accept: 'application/json',
  };
}

function normalizedBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

async function fetchJson(url: string, apiKey: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: authHeaders(apiKey),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new TiingoError(isTimeout ? 'timeout' : 'network');
  }
  if (!response.ok) {
    throw new TiingoError('http', response.status);
  }
  try {
    return await response.json();
  } catch {
    throw new TiingoError('parse', response.status);
  }
}

/**
 * Fetches 24x5 consolidated 5-minute OHLCV bars from Tiingo.
 * Always pass endDate = utcDateOffset(now, +1) to prevent Tiingo truncating overnight bars after 01:00 UTC.
 */
export async function fetchIntraday5m(
  baseUrl: string,
  apiKey: string,
  ticker: string,
  startDate: string,
  endDate: string,
): Promise<Bar[]> {
  const symbol = encodeURIComponent(ticker.toLowerCase());
  const params = new URLSearchParams({
    startDate,
    endDate,
    resampleFreq: '5min',
    afterHours: 'true',
    columns: 'open,high,low,close,volume',
  });
  const url = `${normalizedBaseUrl(baseUrl)}/tiingo/equity/intraday/${symbol}/prices?${params.toString()}`;
  const raw = await fetchJson(url, apiKey);
  if (!Array.isArray(raw)) throw new TiingoError('parse');

  const byTs = new Map<number, Bar>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.date !== 'string') continue;
    const ts = Date.parse(row.date);
    const open = asFiniteNumber(row.open);
    const high = asFiniteNumber(row.high);
    const low = asFiniteNumber(row.low);
    const close = asFiniteNumber(row.close);
    if (!Number.isFinite(ts) || open === null || high === null || low === null || close === null) continue;
    const volume = Math.max(0, asFiniteNumber(row.volume) ?? 0);
    byTs.set(ts, { ts, open, high, low, close, volume });
  }
  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

export async function fetchSnapshot(
  baseUrl: string,
  apiKey: string,
  ticker: string,
): Promise<QuoteSnapshot | null> {
  const symbol = encodeURIComponent(ticker.toLowerCase());
  const url = `${normalizedBaseUrl(baseUrl)}/tiingo/equity/intraday/${symbol}`;
  const raw = await fetchJson(url, apiKey);
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const row = raw[0] as Record<string, unknown>;
  if (!row || typeof row !== 'object' || typeof row.timestamp !== 'string') return null;
  return {
    ticker: typeof row.ticker === 'string' ? row.ticker.toUpperCase() : ticker.toUpperCase(),
    timestamp: row.timestamp,
    tngoLast: asFiniteNumber(row.tngoLast),
    prevClose: asFiniteNumber(row.prevClose),
    open: asFiniteNumber(row.open),
    high: asFiniteNumber(row.high),
    low: asFiniteNumber(row.low),
    volume: asFiniteNumber(row.volume),
    lqSpread: asFiniteNumber(row.lqSpread),
    lqBidPrice: asFiniteNumber(row.lqBidPrice),
    lqAskPrice: asFiniteNumber(row.lqAskPrice),
    lqBidSize: asFiniteNumber(row.lqBidSize),
    lqAskSize: asFiniteNumber(row.lqAskSize),
  };
}

export async function fetchDailyEod(
  baseUrl: string,
  apiKey: string,
  ticker: string,
  startDate: string,
): Promise<DailyBar[]> {
  const symbol = encodeURIComponent(ticker.toLowerCase());
  const params = new URLSearchParams({ startDate });
  const url = `${normalizedBaseUrl(baseUrl)}/tiingo/daily/${symbol}/prices?${params.toString()}`;
  const raw = await fetchJson(url, apiKey);
  if (!Array.isArray(raw)) throw new TiingoError('parse');

  const byDate = new Map<string, DailyBar>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.date !== 'string') continue;
    const date = row.date.slice(0, 10);
    const open = asFiniteNumber(row.open);
    const high = asFiniteNumber(row.high);
    const low = asFiniteNumber(row.low);
    const close = asFiniteNumber(row.close);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || open === null || high === null || low === null || close === null) continue;
    const volume = Math.max(0, asFiniteNumber(row.volume) ?? 0);
    byDate.set(date, { date, open, high, low, close, volume });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
