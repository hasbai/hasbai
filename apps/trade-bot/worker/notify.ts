import { splitTelegram, telegramApi, TelegramError } from '@hasbai/messaging';
import { formatDualTime, sessionLabelZh } from './session';
import type { DailyBias, MarketSignal, SignalKind } from './signals';

export type TelegramTarget = {
  botToken: string | null;
  chatId: string | null;
};

export type DeliveryResult =
  | { ok: true; status: 'sent' }
  | { ok: false; status: 'retry'; kind: 'retry'; retryAfterSeconds: number }
  | { ok: false; status: 'dry_run' | 'failed'; kind: string };

const SIGNAL_META: Record<SignalKind, { icon: string; title: string; tier: string }> = {
  TREND_BULL: { icon: '🟢', title: '1H 主趋势翻多', tier: '趋势' },
  TREND_BEAR: { icon: '🔴', title: '1H 主趋势翻空', tier: '趋势' },
  ENTRY_LONG: { icon: '📈', title: '15m 顺势多头信号', tier: '信号' },
  ENTRY_SHORT: { icon: '📉', title: '15m 顺势空头信号', tier: '信号' },
  EXIT_LONG: { icon: '🏁', title: '1H 趋势转弱平多', tier: '平仓' },
  EXIT_SHORT: { icon: '🏁', title: '1H 趋势转强平空', tier: '平仓' },
  ANOMALY_UP: { icon: '⚡', title: '5m 放量急拉预警', tier: '波动异动' },
  ANOMALY_DOWN: { icon: '⚠️', title: '5m 放量急跌预警', tier: '波动异动' },
  EXHAUSTION_HIGH: { icon: '🔥', title: '15m 极端超买提示', tier: '衰竭警示' },
  EXHAUSTION_LOW: { icon: '❄️', title: '15m 极端超卖提示', tier: '衰竭警示' },
};

function biasLabel(bias: DailyBias): string {
  switch (bias) {
    case 'BULL': return '日线偏多';
    case 'BEAR': return '日线偏空';
    case 'MIXED': return '日线震荡';
    case 'UNKNOWN': return '日线数据不足';
  }
}

function fmtOpt(val: number | null, suffix = ''): string {
  return val === null ? 'N/A' : `${val}${suffix}`;
}

export function formatSignalMessage(signal: MarketSignal, displayTz = 'Asia/Shanghai'): string {
  const meta = SIGNAL_META[signal.kind];
  const m = signal.metrics;
  const stText = m.h1SuperTrendDir === 1 ? '多头' : m.h1SuperTrendDir === -1 ? '空头' : '未知';

  const title = m.exitTimeframe === '15m'
    ? signal.kind === 'EXIT_LONG' ? '15m 趋势转弱平多' : '15m 趋势转强平空'
    : meta.title;
  const lines = [
    `${meta.icon} [${signal.symbol}] ${title}（${meta.tier}）`,
    `价格：${signal.price.toFixed(2)} ｜ 时段：${sessionLabelZh(signal.session)}`,
    `时间：${formatDualTime(signal.ts, displayTz)}`,
    `触发：${signal.reason}`,
    '',
    `多周期指标：`,
    `• 1H：SuperTrend ${stText}（防守 ${fmtOpt(m.h1SuperTrendLine)}）｜ ADX ${fmtOpt(m.h1Adx14)} ｜ RSI ${fmtOpt(m.h1Rsi14)}`,
    `• 15m：VWAP24 ${fmtOpt(m.m15Vwap24)} ｜ RSI ${fmtOpt(m.m15Rsi14)} ｜ RVOL ${fmtOpt(m.m15Rvol, 'x')}`,
    `• 5m：涨跌 ${m.m5RetPct >= 0 ? '+' : ''}${m.m5RetPct}%（15m ${m.m15RetPct !== null ? `${m.m15RetPct >= 0 ? '+' : ''}${m.m15RetPct}%` : 'N/A'}）｜ RVOL ${fmtOpt(m.m5Rvol, 'x')} ｜ 量 ${m.m5Volume}`,
    ...(m.spreadBps !== null ? [`• 流动性：点差 ${m.spreadBps} bps`] : []),
    `• 1D：${biasLabel(m.dailyBias)}（EMA20 ${fmtOpt(m.dailyEma20)} / EMA50 ${fmtOpt(m.dailyEma50)}）${m.dailyNearLevel ? ` ｜ 接近${m.dailyNearLevel}` : ''}`,
  ];
  return lines.join('\n');
}

export async function sendTelegramAlert(target: TelegramTarget, text: string): Promise<DeliveryResult> {
  if (!target.botToken || !target.chatId) {
    return { ok: false, status: 'dry_run', kind: 'missing_config' };
  }

  const chunks = splitTelegram(text, 4000);
  try {
    for (const chunk of chunks) {
      await telegramApi(target.botToken, 'sendMessage', {
        chat_id: target.chatId,
        text: chunk,
        disable_web_page_preview: true,
      });
    }
    return { ok: true, status: 'sent' };
  } catch (error) {
    if (error instanceof TelegramError && error.kind === 'retry') {
      console.warn({ event: 'telegram_delivery_retry', retryAfterSeconds: error.retryAfter });
      return { ok: false, status: 'retry', kind: 'retry', retryAfterSeconds: error.retryAfter };
    }
    const kind = error instanceof TelegramError ? error.kind : 'unknown';
    console.warn({ event: 'telegram_delivery_failed', kind });
    return { ok: false, status: 'failed', kind };
  }
}
