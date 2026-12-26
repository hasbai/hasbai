// Strict zero-lookahead local strategy backtester & optimizer for trade-bot.
// Bundles worker/signals.ts + worker/indicators.ts via wrangler's esbuild
// so indicator math and signal generation match production exactly.
//
// Execution realism guarantees:
// - Signal emitted at bar[i] close -> entry fills at bar[i+1].open (+ slippageBps).
// - Indicator exit (ST flip / exhaustion / opposite trend / time stop) triggered at bar[k] close
//   -> fills at bar[k+1].open (+ slippageBps).
// - Resting stop-loss / take-profit orders check gap-through at bar[k].open first.
// - If both stop and TP touch within bar[k] [low, high], worst-case STOP-FIRST is assumed.
// - Breakeven / trailing stop updates computed from bar[k] only take effect starting bar[k+1].
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLevelBook } from './structure-exits.ts';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const EVAL_LOOKBACK_MS = 7 * DAY_MS;
const EVAL_CHUNK_MS = 7 * DAY_MS;

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const asJson = args.includes('--json');

function getArgValue(flag) {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function resolveDefaultFile() {
  const history = join(root, '.local-trade-bot', 'QQQ-history.json');
  if (existsSync(history)) return history;
  return join(root, '.local-trade-bot', 'QQQ-d1-snapshot.json');
}

function findFirstBarAtOrAfter(bars, targetTs) {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].ts >= targetTs) {
      found = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return found >= 0 ? bars[found] : null;
}

function r2(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

function r1(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

function mean(vals) {
  if (vals.length === 0) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function classifyEntryTrigger(sig) {
  if (sig.reason.includes('BB/KC')) return 'SQUEEZE';
  if (sig.reason.includes('SuperTrend')) return 'ST15M_FLIP';
  return 'OTHER';
}

function classifyDailyAlignment(sig) {
  const bias = sig.metrics?.dailyBias ?? 'UNKNOWN';
  if (bias === 'UNKNOWN') return 'UNKNOWN';
  if (bias === 'MIXED') return 'MIXED';
  if ((sig.direction === 1 && bias === 'BULL') || (sig.direction === -1 && bias === 'BEAR')) return 'ALIGNED';
  return 'COUNTER';
}

function summarizeForwardGroup(items) {
  const horizons = [
    ['1h', 'ret1hPct'],
    ['4h', 'ret4hPct'],
    ['12h', 'ret12hPct'],
    ['24h', 'ret24hPct'],
  ];
  const out = { count: items.length };
  for (const [label, key] of horizons) {
    const vals = items.map((x) => x[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (vals.length === 0) {
      out[`n${label}`] = 0;
      out[`wr${label}`] = null;
      out[`avg${label}`] = null;
    } else {
      const wins = vals.filter((v) => v > 0).length;
      out[`n${label}`] = vals.length;
      out[`wr${label}`] = r1((wins / vals.length) * 100);
      out[`avg${label}`] = r2(mean(vals));
    }
  }
  return out;
}

function summarizeTrades(trades) {
  if (trades.length === 0) {
    return {
      trades: 0,
      longs: 0,
      shorts: 0,
      longTotPct: 0,
      shortTotPct: 0,
      winRatePct: null,
      avgReturnPct: null,
      avgWinPct: null,
      avgLossPct: null,
      payoffRatio: null,
      profitFactor: null,
      totalReturnPct: 0,
      maxDrawdownPct: 0,
      avgHoldHours: null,
      exitReasons: {},
    };
  }
  const wins = trades.filter((t) => t.retPct > 0);
  const losses = trades.filter((t) => t.retPct <= 0);
  const longs = trades.filter((t) => t.direction === 1);
  const shorts = trades.filter((t) => t.direction === -1);
  const grossWin = wins.reduce((s, t) => s + t.retPct, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.retPct, 0));

  let equity = 1;
  let peak = 1;
  let maxDd = 0;
  let longEq = 1;
  let shortEq = 1;
  const exitReasons = {};
  for (const t of trades) {
    equity *= 1 + t.retPct / 100;
    if (equity > peak) peak = equity;
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
    if (t.direction === 1) longEq *= 1 + t.retPct / 100;
    else shortEq *= 1 + t.retPct / 100;
    exitReasons[t.exitReason] = (exitReasons[t.exitReason] ?? 0) + 1;
  }
  return {
    trades: trades.length,
    longs: longs.length,
    shorts: shorts.length,
    longTotPct: r2((longEq - 1) * 100),
    shortTotPct: r2((shortEq - 1) * 100),
    winRatePct: r1((wins.length / trades.length) * 100),
    avgReturnPct: r2(mean(trades.map((t) => t.retPct))),
    avgWinPct: wins.length > 0 ? r2(mean(wins.map((t) => t.retPct))) : null,
    avgLossPct: losses.length > 0 ? r2(mean(losses.map((t) => t.retPct))) : null,
    payoffRatio: wins.length && grossLoss > 0 ? r2((grossWin / wins.length) / (grossLoss / losses.length)) : null,
    profitFactor: grossLoss > 0 ? r2(grossWin / grossLoss) : grossWin > 0 ? 999 : null,
    totalReturnPct: r2((equity - 1) * 100),
    maxDrawdownPct: r2(maxDd),
    avgHoldHours: r1(mean(trades.map((t) => t.holdHours))),
    exitReasons,
  };
}

function calcTradeReturnPct(direction, entryPrice, exitPrice, slippageBps) {
  const slip = slippageBps / 10_000;
  if (direction === 1) {
    const fillIn = entryPrice * (1 + slip);
    const fillOut = exitPrice * (1 - slip);
    return ((fillOut - fillIn) / fillIn) * 100;
  }
  const fillIn = entryPrice * (1 - slip);
  const fillOut = exitPrice * (1 + slip);
  return ((fillIn - fillOut) / fillIn) * 100;
}

function passesEntryFilter(sig, filter) {
  if (!filter) return true;
  const m = sig.metrics ?? {};
  if (filter.noOvernight && sig.session === 'OVERNIGHT') return false;
  if (filter.rthOnly && sig.session !== 'RTH') return false;
  if (filter.minAdx !== undefined && (m.h1Adx14 === null || m.h1Adx14 === undefined || m.h1Adx14 < filter.minAdx)) {
    return false;
  }
  if (filter.dailyAligned) {
    if (sig.direction === 1 && m.dailyBias === 'BEAR') return false;
    if (sig.direction === -1 && m.dailyBias === 'BULL') return false;
  }
  if (filter.dailyStrict) {
    if (sig.direction === 1 && m.dailyBias !== 'BULL') return false;
    if (sig.direction === -1 && m.dailyBias !== 'BEAR') return false;
  }
  if (filter.trigger && classifyEntryTrigger(sig) !== filter.trigger) return false;
  if (filter.direction !== undefined && sig.direction !== filter.direction) return false;
  return true;
}

/**
 * Strict zero-lookahead single-position simulator.
 * Entries and indicator-based exits queue on bar[i] close and execute on bar[i+1].open.
 * Resting stop/TP orders check gap-through at bar.open first and assume worst-case STOP-FIRST on same-bar touch.
 */
function runStrategy(name, ctx, opts) {
  const { bars5m, bars15m, bars1h, m15Atr, h1Atr, m15St, h1St, signalsByBarTs, slippageBps, startTs, endTs } = ctx;
  const trades = [];
  const levels = opts.structure ? createLevelBook(bars15m, m15Atr) : null;
  let pos = null;
  let pendingExit = null; // { reason }
  let pendingEntry = null; // { direction, risk, tpMult, signalTs }
  let m15Idx = -1;
  let h1Idx = -1;
  let prevM15Dir = 0;
  let prevH1Dir = 0;
  let realizedEq = 1;
  let mtmPeak = 1;
  let mtmMaxDd = 0;

  const recordMtm = (eqVal) => {
    const safe = Math.max(0, eqVal);
    if (safe > mtmPeak) mtmPeak = safe;
    if (mtmPeak > 0) {
      const dd = ((mtmPeak - safe) / mtmPeak) * 100;
      if (dd > mtmMaxDd) mtmMaxDd = dd;
    }
  };

  const closeAt = (exitTs, exitPrice, reason) => {
    const retPct = calcTradeReturnPct(pos.direction, pos.entryPrice, exitPrice, slippageBps);
    realizedEq *= 1 + retPct / 100;
    recordMtm(realizedEq);
    trades.push({
      strategy: name,
      direction: pos.direction,
      entryKind: pos.entryKind,
      entryTs: pos.entryTs,
      exitTs,
      entryPrice: pos.entryPrice,
      exitPrice,
      retPct,
      holdHours: (exitTs - pos.entryTs) / HOUR_MS,
      exitReason: reason,
      ...(levels && { stop: pos.plan?.stop ?? null, target: pos.plan?.[opts.structure] ?? null }),
    });
    pos = null;
  };

  const queueSignalExits = (sigs) => {
    if (!pos || pendingExit || sigs.length === 0) return;
    if (opts.mode === 'hybrid') {
      const oppExhaustion = sigs.some((s) =>
        pos.direction === 1 ? s.kind === 'EXHAUSTION_HIGH' : s.kind === 'EXHAUSTION_LOW',
      );
      if (oppExhaustion) pendingExit = { reason: 'EXHAUSTION_EXIT' };
    } else if (opts.mode === 'prod_unified') {
      const exitSig = sigs.find((s) =>
        pos.direction === 1 ? s.kind === 'EXIT_LONG' : s.kind === 'EXIT_SHORT',
      );
      if (exitSig) pendingExit = { reason: exitSig.kind };
    } else if (opts.mode === 'trend_flip' || opts.mode === 'trend_flip_daily') {
      const flipSig = sigs.find((s) =>
        pos.direction === 1 ? s.kind === 'TREND_BEAR' : s.kind === 'TREND_BULL',
      );
      if (flipSig) {
        pendingExit = { reason: 'TREND_FLIP' };
        if (opts.mode === 'trend_flip' || passesEntryFilter(flipSig, { dailyAligned: true })) {
          pendingEntry = { direction: flipSig.direction, entryKind: flipSig.kind, risk: 0, tpMult: null, signalTs: flipSig.ts };
        }
      }
    }
  };

  const queueSignalEntries = (sigs, refClose) => {
    if ((!pos || pendingExit) && !pendingEntry && sigs.length > 0) {
      if (opts.mode === 'prod_unified') {
        for (const sig of sigs) {
          const trend = sig.kind === 'TREND_BULL' || sig.kind === 'TREND_BEAR';
          const entry = sig.kind === 'ENTRY_LONG' || sig.kind === 'ENTRY_SHORT';
          if (!trend && !(entry && !opts.trendOnly)) continue;
          if (opts.minAtrPct && (h1Idx < 13 || h1Atr[h1Idx] / bars1h[h1Idx].close < opts.minAtrPct / 100)) continue;
          if (opts.cooldownMs) {
            // The signal timestamp is the start of the last 5m slot. Never inspect the next fill.
            const lastExit = trades.at(-1)?.exitTs;
            if (pendingExit || (lastExit != null && sig.ts + 5 * 60_000 - lastExit < opts.cooldownMs)) continue;
          }
          // Levels use the signal close, never the next open (which may gap).
          const plan = levels?.plan(sig.direction, bars15m[m15Idx].close);
          pendingEntry = { direction: sig.direction, entryKind: sig.kind, signalTs: sig.ts, plan, risk: 0 };
          break;
        }
      } else if (opts.mode === 'trend_flip' || opts.mode === 'trend_flip_daily') {
        if (!pos) {
          for (const sig of sigs) {
            if (sig.kind !== 'TREND_BULL' && sig.kind !== 'TREND_BEAR') continue;
            if (opts.mode === 'trend_flip_daily' && !passesEntryFilter(sig, { dailyAligned: true })) continue;
            pendingEntry = { direction: sig.direction, entryKind: sig.kind, risk: 0, tpMult: null, signalTs: sig.ts };
            break;
          }
        }
      } else if (!pos) {
        for (const sig of sigs) {
          if (sig.kind !== 'ENTRY_LONG' && sig.kind !== 'ENTRY_SHORT') continue;
          if (!passesEntryFilter(sig, opts.filter)) continue;
          let risk = 0;
          if (opts.stopBasis === 'atr15') {
            const a = m15Idx >= 0 ? m15Atr[m15Idx] : refClose * 0.004;
            risk = Math.max(a * (opts.stopMult ?? 2.0), refClose * 0.002);
          } else if (opts.stopBasis === 'atr1h') {
            const a = h1Idx >= 0 ? h1Atr[h1Idx] : refClose * 0.008;
            risk = Math.max(a * (opts.stopMult ?? 1.5), refClose * 0.003);
          }
          pendingEntry = {
            direction: sig.direction,
            entryKind: sig.kind,
            risk,
            tpMult: opts.tpMult ?? null,
            beArmedAtR: opts.beArmedAtR ?? 1.0,
            trailAfterR: opts.trailAfterR ?? 0,
            trailTf: opts.trailTf ?? '15m',
            maxHoldHours: opts.maxHoldHours ?? null,
            signalTs: sig.ts,
          };
          break;
        }
      }
    }
  };

  const advanceIndicators = (throughTs) => {
    let m15ClosedNow = false;
    let h1ClosedNow = false;
    let m15FlippedAgainst = false;
    let h1FlippedAgainst = false;

    while (m15Idx + 1 < bars15m.length && bars15m[m15Idx + 1].ts + 10 * 60_000 <= throughTs) {
      m15Idx++;
      m15ClosedNow = true;
      const newDir = m15St.direction[m15Idx];
      if (pos && prevM15Dir !== 0 && newDir !== prevM15Dir && newDir === -pos.direction) {
        m15FlippedAgainst = true;
      }
      prevM15Dir = newDir;
    }
    while (h1Idx + 1 < bars1h.length && bars1h[h1Idx + 1].ts + 55 * 60_000 <= throughTs) {
      h1Idx++;
      h1ClosedNow = true;
      const newDir = h1St.direction[h1Idx];
      if (pos && prevH1Dir !== 0 && newDir !== prevH1Dir && newDir === -pos.direction) {
        h1FlippedAgainst = true;
      }
      prevH1Dir = newDir;
    }

    if (!pendingExit) {
      if (m15FlippedAgainst && opts.mode === 'st15m_or_st1h') {
        pendingExit = { reason: 'ST15M_FLIP' };
      } else if (h1FlippedAgainst && ['st15m_or_st1h', 'st1h', 'st1h_hard_sl'].includes(opts.mode)) {
        pendingExit = { reason: 'ST1H_FLIP' };
      }
    }
    return { m15ClosedNow, h1ClosedNow };
  };

  for (const bar of bars5m) {
    if (bar.ts < startTs) {
      levels?.advance(bar.ts, bar.close);
      continue;
    }
    if (bar.ts > endTs) break;
    // A missing final 5m slot can leave completed indicators between two available bars.
    advanceIndicators(bar.ts - 5 * 60_000);

    const allBarSigs = signalsByBarTs.get(bar.ts) ?? [];
    // Signals from quiet/missing bar slots whose ts precedes bar.ts fill at THIS bar's open (first available open).
    const openSigs = allBarSigs.filter((s) => s.ts < bar.ts);
    const closeSigs = allBarSigs.filter((s) => s.ts >= bar.ts);
    if (openSigs.length > 0) {
      levels?.advance(openSigs[0].ts, bars15m[m15Idx].close);
      queueSignalExits(openSigs);
      queueSignalEntries(openSigs, bar.open);
    }

    // Step 1: Execute any queued exit from previous bar's close (or gap-delayed quiet-bucket signal) at THIS bar's OPEN
    if (pos && pendingExit) {
      closeAt(bar.ts, bar.open, pendingExit.reason);
      pendingExit = null;
    }

    // Step 2: Execute any queued entry from previous bar's close at THIS bar's OPEN
    if (!pos && pendingEntry) {
      const entryPrice = bar.open;
      const risk = pendingEntry.risk;
      pos = {
        direction: pendingEntry.direction,
        entryKind: pendingEntry.entryKind,
        entryTs: bar.ts,
        entryPrice,
        plan: pendingEntry.plan,
        risk,
        stopPrice:
          risk > 0
            ? pendingEntry.direction === 1
              ? entryPrice - risk
              : entryPrice + risk
            : null,
        tpPrice:
          risk > 0 && pendingEntry.tpMult
            ? pendingEntry.direction === 1
              ? entryPrice + risk * pendingEntry.tpMult
              : entryPrice - risk * pendingEntry.tpMult
            : null,
        movedToBe: false,
        beArmedAtR: pendingEntry.beArmedAtR ?? 1.0,
        trailAfterR: pendingEntry.trailAfterR ?? 0,
        trailTf: pendingEntry.trailTf ?? '15m',
        maxHoldHours: pendingEntry.maxHoldHours ?? null,
      };
      pendingEntry = null;
    }

    // Step 3: Check resting stop-loss / take-profit orders against THIS bar (using stop/TP set as of prev bar close)
    let closedIntraday = false;
    if (pos && (pos.stopPrice !== null || pos.tpPrice !== null)) {
      const stopPrice = pos.stopPrice;
      const tpPrice = pos.tpPrice;
      const stopGap =
        stopPrice !== null && (pos.direction === 1 ? bar.open <= stopPrice : bar.open >= stopPrice);
      const tpGap =
        tpPrice !== null && (pos.direction === 1 ? bar.open >= tpPrice : bar.open <= tpPrice);

      if (stopGap) {
        closeAt(bar.ts, bar.open, pos.movedToBe ? 'TRAIL_OR_BE_STOP' : 'HARD_STOP');
        closedIntraday = true;
      } else if (tpGap) {
        closeAt(bar.ts, bar.open, 'TP_TARGET');
        closedIntraday = true;
      } else {
        const stopHit =
          stopPrice !== null && (pos.direction === 1 ? bar.low <= stopPrice : bar.high >= stopPrice);
        const tpHit =
          tpPrice !== null && (pos.direction === 1 ? bar.high >= tpPrice : bar.low <= tpPrice);
        // Conservative worst-case tie-break: STOP before TP if both hit in same 5m bar.
        if (stopHit) {
          closeAt(bar.ts, stopPrice, pos.movedToBe ? 'TRAIL_OR_BE_STOP' : 'HARD_STOP');
          closedIntraday = true;
        } else if (tpHit) {
          closeAt(bar.ts, tpPrice, 'TP_TARGET');
          closedIntraday = true;
        }
      }
    }

    // Indicators closing with this bar are only tradable at the following open.
    const { m15ClosedNow, h1ClosedNow } = advanceIndicators(bar.ts);
    levels?.advance(bar.ts, bar.close);
    if (pos && !closedIntraday) {
      if (opts.mode === 'hybrid') {
        const oppExhaustion = closeSigs.some((s) =>
          pos.direction === 1 ? s.kind === 'EXHAUSTION_HIGH' : s.kind === 'EXHAUSTION_LOW',
        );
        const holdHours = (bar.ts - pos.entryTs) / HOUR_MS;
        if (oppExhaustion) {
          pendingExit = { reason: 'EXHAUSTION_EXIT' };
        } else if (pos.maxHoldHours !== null && holdHours >= pos.maxHoldHours) {
          pendingExit = { reason: 'TIME_STOP' };
        } else {
          // Update breakeven & trailing stop ONLY for next bar onwards (bar.ts + 1)
          const favMove = pos.direction === 1 ? bar.high - pos.entryPrice : pos.entryPrice - bar.low;
          const favR = pos.risk > 0 ? favMove / pos.risk : 0;
          if (pos.risk > 0 && favR >= pos.beArmedAtR && !pos.movedToBe) {
            pos.stopPrice = pos.entryPrice;
            pos.movedToBe = true;
          }
          const canTrail = favR >= pos.trailAfterR;
          if (canTrail && pos.trailTf === '15m' && m15ClosedNow && m15Idx >= 0 && m15St.direction[m15Idx] === pos.direction) {
            const stLine = m15St.line[m15Idx];
            if (pos.direction === 1 && stLine > pos.stopPrice && stLine < bar.close) {
              pos.stopPrice = stLine;
              pos.movedToBe = true;
            } else if (pos.direction === -1 && stLine < pos.stopPrice && stLine > bar.close) {
              pos.stopPrice = stLine;
              pos.movedToBe = true;
            }
          } else if (canTrail && pos.trailTf === '1h' && h1ClosedNow && h1Idx >= 0 && h1St.direction[h1Idx] === pos.direction) {
            const stLine = h1St.line[h1Idx];
            if (pos.direction === 1 && stLine > pos.stopPrice && stLine < bar.close) {
              pos.stopPrice = stLine;
              pos.movedToBe = true;
            } else if (pos.direction === -1 && stLine < pos.stopPrice && stLine > bar.close) {
              pos.stopPrice = stLine;
              pos.movedToBe = true;
            }
          }
        }
      } else {
        queueSignalExits(closeSigs);
        // The bot can only alert after a close. These are not resting orders at the level.
        if (!pendingExit && pos.plan) {
          const reason = levels.onClose(opts.structure, pos, bar.close);
          if (reason) pendingExit = { reason };
        }
      }
    }

    // Step 6: Evaluate new entries when flat (and no entry already queued)
    queueSignalEntries(closeSigs, bar.close);

    // Mark-to-market intrabar equity tracking for apples-to-apples max drawdown vs buy-and-hold.
    if (pos && !closedIntraday) {
      const favPrice = pos.direction === 1 ? bar.high : bar.low;
      const advPrice = pos.direction === 1 ? bar.low : bar.high;
      const favEq = realizedEq * (1 + calcTradeReturnPct(pos.direction, pos.entryPrice, favPrice, slippageBps) / 100);
      const advEq = realizedEq * (1 + calcTradeReturnPct(pos.direction, pos.entryPrice, advPrice, slippageBps) / 100);
      recordMtm(favEq);
      recordMtm(advEq);
    }
  }

  if (pos) {
    const lastBar = bars5m.filter((b) => b.ts <= endTs).at(-1);
    if (lastBar) closeAt(lastBar.ts, lastBar.close, 'END_OF_DATA');
  }

  const gross = trades.reduce((equity, t) =>
    equity * (1 + calcTradeReturnPct(t.direction, t.entryPrice, t.exitPrice, 0) / 100), 1);
  return {
    name, ...summarizeTrades(trades), grossReturnPct: r2((gross - 1) * 100),
    maxDrawdownPct: r2(mtmMaxDd), rawTrades: trades,
  };
}

function runBuyAndHold(bars5m, startTs, endTs) {
  const slice = bars5m.filter((b) => b.ts >= startTs && b.ts <= endTs);
  if (slice.length < 2) return { name: 'C3_buy_and_hold', totalReturnPct: 0, maxDrawdownPct: 0 };
  const startPrice = slice[0].open;
  let peak = startPrice;
  let maxDd = 0;
  for (const b of slice) {
    if (b.high > peak) peak = b.high;
    const dd = ((peak - b.low) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
  }
  const endPrice = slice[slice.length - 1].close;
  return {
    name: 'C3_buy_and_hold',
    trades: 1,
    longs: 1,
    shorts: 0,
    longTotPct: r2(((endPrice - startPrice) / startPrice) * 100),
    shortTotPct: 0,
    winRatePct: endPrice >= startPrice ? 100 : 0,
    avgReturnPct: r2(((endPrice - startPrice) / startPrice) * 100),
    avgWinPct: endPrice >= startPrice ? r2(((endPrice - startPrice) / startPrice) * 100) : null,
    avgLossPct: endPrice < startPrice ? r2(((endPrice - startPrice) / startPrice) * 100) : null,
    profitFactor: null,
    totalReturnPct: r2(((endPrice - startPrice) / startPrice) * 100),
    maxDrawdownPct: r2(maxDd),
    avgHoldHours: r1((slice[slice.length - 1].ts - slice[0].ts) / HOUR_MS),
    exitReasons: { END_OF_DATA: 1 },
  };
}

function fmtTable(rows, columns) {
  const widths = columns.map((c) =>
    Math.max(c.label.length, ...rows.map((r) => String(r[c.key] ?? '—').length)),
  );
  const line = (cells) => cells.map((v, i) => String(v).padEnd(widths[i])).join(' | ');
  const sep = widths.map((w) => '-'.repeat(w)).join('-+-');
  return [line(columns.map((c) => c.label)), sep, ...rows.map((r) => line(columns.map((c) => r[c.key] ?? '—')))].join('\n');
}

const filePath = resolve(getArgValue('--file') ?? resolveDefaultFile());
const slippageBpsRaw = Number(getArgValue('--slippage-bps') ?? '2');
const slippageBps = Number.isFinite(slippageBpsRaw) && slippageBpsRaw >= 0 ? slippageBpsRaw : 2;

if (!existsSync(filePath)) {
  console.error(`History file not found: ${filePath}\nRun: node scripts/fetch-history.mjs --source tiingo --symbol QQQ --start 2026-01-01`);
  process.exit(1);
}

const dataset = JSON.parse(readFileSync(filePath, 'utf8'));
const { symbol, bars5m = [], bars1d = [] } = dataset;
if (bars5m.length < 450) {
  console.error(`Insufficient 5m bars (${bars5m.length}). Need at least 450 bars.`);
  process.exit(1);
}

// Data gap audit (> 4 calendar days indicates potential missing week / fetch gap)
const largeGaps = [];
for (let i = 1; i < bars5m.length; i++) {
  const gapDays = (bars5m[i].ts - bars5m[i - 1].ts) / DAY_MS;
  if (gapDays > 4) {
    largeGaps.push({
      from: new Date(bars5m[i - 1].ts).toISOString().slice(0, 10),
      to: new Date(bars5m[i].ts).toISOString().slice(0, 10),
      days: r1(gapDays),
    });
  }
}

const require = createRequire(import.meta.url);
const runtimeRequire = createRequire(require.resolve('wrangler'));
const { build } = runtimeRequire('esbuild');

const tmpDir = mkdtempSync(join(tmpdir(), 'trade-bot-backtest-'));
try {
  const entryPath = join(tmpDir, 'entry.ts');
  const outPath = join(tmpDir, 'bundle.mjs');
  writeFileSync(
    entryPath,
    `export { emptyEvalState, evaluateMarket, signedReturnPct } from ${JSON.stringify(resolve(root, 'worker/signals.ts'))};\n` +
      `export { atr, resampleBars, superTrend } from ${JSON.stringify(resolve(root, 'worker/indicators.ts'))};\n`,
  );
  await build({
    entryPoints: [entryPath],
    bundle: true,
    outfile: outPath,
    format: 'esm',
    platform: 'node',
    target: 'node22',
  });
  const { emptyEvalState, evaluateMarket, signedReturnPct, atr, resampleBars, superTrend } = await import(
    pathToFileURL(outPath).href
  );

  let warmIdx = -1;
  for (let i = 360; i < bars5m.length; i++) {
    const slice = bars5m.slice(0, i);
    const r15 = resampleBars(slice, 15).completedBars;
    const r60 = resampleBars(slice, 60).completedBars;
    if (r15.length >= 25 && r60.length >= 15) {
      warmIdx = i;
      break;
    }
  }
  if (warmIdx < 0) throw new Error('Could not satisfy warmup requirement (>=25 15m & >=15 1H bars).');

  const warmRes = evaluateMarket({
    symbol,
    bars5m: bars5m.slice(0, warmIdx),
    bars1d,
    snapshot: null,
    prevState: emptyEvalState(),
  });
  const evalStartTs = warmRes.nextState.last5mTs + 1;
  const lastTs = bars5m[bars5m.length - 1].ts;

  // An early exit changes which later ENTRY becomes the tracked position. Replay each policy separately.
  function replay(initialState, endTs, exitOnProfitable15mFlip) {
    let cursorState = { ...initialState, openPosition: null, cooldowns: {} };
    const allSignals = [];
    while (cursorState.last5mTs < endTs) {
      const sinceTs = cursorState.last5mTs - EVAL_LOOKBACK_MS;
      const nextBar = findFirstBarAtOrAfter(bars5m, cursorState.last5mTs + 1);
      if (!nextBar || nextBar.ts > endTs) break;
      const chunkEndTs = Math.min(endTs, nextBar.ts + EVAL_CHUNK_MS);
      const chunkBars = bars5m.filter((b) => b.ts >= sinceTs && b.ts <= chunkEndTs);
      const { signals, nextState } = evaluateMarket({
        symbol,
        bars5m: chunkBars,
        bars1d,
        snapshot: null,
        prevState: cursorState,
        exitOnProfitable15mFlip,
      });
      allSignals.push(...signals);
      if (nextState.last5mTs <= cursorState.last5mTs) break;
      cursorState = nextState;
    }
    return { signals: allSignals, state: cursorState };
  }

  const experiment = replay(warmRes.nextState, lastTs, true);
  const baseline = replay(warmRes.nextState, lastTs, false);
  const seen = new Set();
  const dedupedSignals = [];
  for (const sig of baseline.signals) {
    const key = `${sig.symbol}|${sig.ts}|${sig.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const dir = sig.direction === -1 ? -1 : 1;
    const b1 = findFirstBarAtOrAfter(bars5m, sig.ts + HOUR_MS);
    const b4 = findFirstBarAtOrAfter(bars5m, sig.ts + 4 * HOUR_MS);
    const b12 = findFirstBarAtOrAfter(bars5m, sig.ts + 12 * HOUR_MS);
    const b24 = findFirstBarAtOrAfter(bars5m, sig.ts + 24 * HOUR_MS);
    dedupedSignals.push({
      ...sig,
      ret1hPct: b1 ? signedReturnPct(sig.price, b1.close, dir) : null,
      ret4hPct: b4 ? signedReturnPct(sig.price, b4.close, dir) : null,
      ret12hPct: b12 ? signedReturnPct(sig.price, b12.close, dir) : null,
      ret24hPct: b24 ? signedReturnPct(sig.price, b24.close, dir) : null,
    });
  }

  // Forward-return audits
  const entrySigs = dedupedSignals.filter((s) => s.kind === 'ENTRY_LONG' || s.kind === 'ENTRY_SHORT');
  const groupAudit = (items, keyFn) => {
    const map = {};
    for (const s of items) (map[keyFn(s)] ??= []).push(s);
    return Object.keys(map)
      .sort()
      .map((k) => ({ key: k, ...summarizeForwardGroup(map[k]) }));
  };

  const forwardByKind = groupAudit(dedupedSignals, (s) => s.kind);
  const forwardEntryBySession = groupAudit(entrySigs, (s) => s.session);
  const forwardEntryByTrigger = groupAudit(entrySigs, classifyEntryTrigger);
  const forwardEntryByDaily = groupAudit(entrySigs, classifyDailyAlignment);
  const forwardEntryByAdx = groupAudit(entrySigs, (s) => {
    const a = s.metrics?.h1Adx14;
    if (a === null || a === undefined) return 'UNKNOWN';
    if (a < 20) return 'ADX<20';
    if (a < 30) return 'ADX20-30';
    return 'ADX>=30';
  });

  // Precompute causal indicators on completed resampled bars
  const bars15m = resampleBars(bars5m, 15).completedBars;
  const bars1h = resampleBars(bars5m, 60).completedBars;
  const m15Atr = atr(bars15m, 14);
  const h1Atr = atr(bars1h, 14);
  const m15St = superTrend(bars15m, 10, 2.5);
  const h1St = superTrend(bars1h, 10, 3.0);

  function indexSignals(signals) {
    const byTs = new Map();
    for (const sig of signals) {
      const target = findFirstBarAtOrAfter(bars5m, sig.ts);
      if (!target) continue;
      const list = byTs.get(target.ts) ?? [];
      list.push(sig);
      byTs.set(target.ts, list);
    }
    return byTs;
  }

  const strategies = [
    ['0_BASELINE_1H_EXIT', { mode: 'prod_unified' }],
    ['A1_entry_st15m_exit', { mode: 'st15m_or_st1h' }],
    ['A2_entry_st1h_exit', { mode: 'st1h' }],
    ['A3_st1h_hard_sl_15m', { mode: 'st1h_hard_sl', stopBasis: 'atr15', stopMult: 2.0 }],
    ['A3b_st1h_hard_sl_1h', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5 }],
    ['A4_hybrid_trail_15m', { mode: 'hybrid', stopBasis: 'atr15', stopMult: 2.0, beArmedAtR: 1.0, trailAfterR: 1.0, trailTf: '15m', tpMult: 2.5, maxHoldHours: 48 }],
    ['A5_hybrid_wide_1h', { mode: 'hybrid', stopBasis: 'atr1h', stopMult: 1.5, beArmedAtR: 1.0, trailAfterR: 1.5, trailTf: '1h', tpMult: 3.0, maxHoldHours: 72 }],
    ['B1_no_ovn_st1h_sl', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { noOvernight: true } }],
    ['B2_rth_st1h_sl', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { rthOnly: true } }],
    ['B3_adx20_st1h_sl', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { minAdx: 20 } }],
    ['B4_daily_st1h_sl', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { dailyAligned: true } }],
    ['B4b_daily_strict_st1h', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { dailyStrict: true } }],
    ['B5_squeeze_st1h_sl', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { trigger: 'SQUEEZE' } }],
    ['B6_st15flip_st1h_sl', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { trigger: 'ST15M_FLIP' } }],
    ['B7_comb_st1h_sl', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { noOvernight: true, dailyAligned: true, minAdx: 20 } }],
    ['B7b_comb_hybrid_1h', { mode: 'hybrid', stopBasis: 'atr1h', stopMult: 1.5, beArmedAtR: 1.0, trailAfterR: 1.5, trailTf: '1h', tpMult: 3.0, maxHoldHours: 72, filter: { noOvernight: true, dailyAligned: true, minAdx: 20 } }],
    ['B7c_comb_noovn_daily', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { noOvernight: true, dailyAligned: true } }],
    ['B7d_comb_long_only', { mode: 'st1h_hard_sl', stopBasis: 'atr1h', stopMult: 1.5, filter: { noOvernight: true, dailyAligned: true, direction: 1 } }],
    ['C1_trend_flip_all', { mode: 'trend_flip' }],
    ['C2_trend_flip_daily', { mode: 'trend_flip_daily' }],
  ];

  function compare(startTs, endTs, signals, experimentSignals) {
    const ctx = { bars5m, bars15m, bars1h, m15Atr, h1Atr, m15St, h1St, slippageBps, startTs, endTs };
    const baseCtx = { ...ctx, signalsByBarTs: indexSignals(signals) };
    const results = strategies.map(([name, opts]) => runStrategy(name, baseCtx, opts));
    results.splice(1, 0, runStrategy('0_EXPERIMENT_15M_EXIT', {
      ...ctx, signalsByBarTs: indexSignals(experimentSignals),
    }, { mode: 'prod_unified' }));
    for (const [name, structure, filter] of [
      ['D1_pivot_stop', 'hold'],
      ['D2_pivot_nearest', 'nearest'],
      ['D3_pivot_min_2R', 'target'],
      ['D4_pivot_trail', 'trail'],
      ['E1_trend_2R', 'target', { trendOnly: true }],
      ['E2_trend_atr_2R', 'target', { trendOnly: true, minAtrPct: 0.5 }],
      ['E3_cooldown_24h_2R', 'target', { cooldownMs: DAY_MS }],
    ]) {
      results.push(runStrategy(name, baseCtx, { mode: 'prod_unified', structure, ...filter }));
    }
    results.push({ ...runBuyAndHold(bars5m, startTs, endTs), rawTrades: [] });
    return results;
  }

  const fullResults = compare(evalStartTs, lastTs, dedupedSignals, experiment.signals);
  const spanDays = (lastTs - bars5m[0].ts) / DAY_MS;
  let splitResults = null;
  if (spanDays >= 90) {
    // Split at the start of the midpoint UTC day. Keep indicator seeds but start both portfolios flat.
    const midTs = Math.floor((evalStartTs + lastTs) / (2 * DAY_MS)) * DAY_MS - 1;
    const first = replay(warmRes.nextState, midTs, true);
    const baseFirst = replay(warmRes.nextState, midTs, false);
    const second = replay(first.state, lastTs, true);
    const baseSecond = replay(baseFirst.state, lastTs, false);
    splitResults = {
      h1Range: `${new Date(evalStartTs).toISOString().slice(0, 10)}..${new Date(midTs).toISOString().slice(0, 10)}`,
      h2Range: `${new Date(midTs + 1).toISOString().slice(0, 10)}..${new Date(lastTs).toISOString().slice(0, 10)}`,
      h1: compare(evalStartTs, midTs, baseFirst.signals, first.signals),
      h2: compare(midTs + 1, lastTs, baseSecond.signals, second.signals),
    };
  }

  const strip = ({ rawTrades, ...rest }) => args.includes('--include-trades') ? { ...rest, rawTrades } : rest;
  const report = {
    symbol,
    source: dataset.source ?? 'file',
    filePath,
    slippageBps,
    bars5m: bars5m.length,
    bars1d: bars1d.length,
    spanDays: r1(spanDays),
    first5mUtc: new Date(bars5m[0].ts).toISOString(),
    last5mUtc: new Date(lastTs).toISOString(),
    evalStartUtc: new Date(evalStartTs).toISOString(),
    largeGaps,
    signalCount: dedupedSignals.length,
    forwardByKind,
    forwardEntryBySession,
    forwardEntryByTrigger,
    forwardEntryByDaily,
    forwardEntryByAdx,
    strategies: fullResults.map(strip),
    split: splitResults
      ? {
          h1Range: splitResults.h1Range,
          h2Range: splitResults.h2Range,
          h1: splitResults.h1.map(strip),
          h2: splitResults.h2.map(strip),
        }
      : null,
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const fwdCols = [
      { key: 'key', label: 'GROUP' },
      { key: 'count', label: 'N' },
      { key: 'wr1h', label: 'WR1H%' },
      { key: 'avg1h', label: 'AVG1H%' },
      { key: 'wr4h', label: 'WR4H%' },
      { key: 'avg4h', label: 'AVG4H%' },
      { key: 'wr12h', label: 'WR12H%' },
      { key: 'avg12h', label: 'AVG12H%' },
      { key: 'wr24h', label: 'WR24H%' },
      { key: 'avg24h', label: 'AVG24H%' },
    ];
    const stratCols = [
      { key: 'name', label: 'STRATEGY' },
      { key: 'trades', label: 'TRD' },
      { key: 'winRatePct', label: 'WR%' },
      { key: 'avgReturnPct', label: 'AVG%' },
      { key: 'avgWinPct', label: 'AVG_WIN%' },
      { key: 'avgLossPct', label: 'AVG_LOSS%' },
      { key: 'payoffRatio', label: 'PAYOFF' },
      { key: 'profitFactor', label: 'PF' },
      { key: 'grossReturnPct', label: 'GROSS%' },
      { key: 'totalReturnPct', label: 'TOT%' },
      { key: 'longTotPct', label: 'LONG%' },
      { key: 'shortTotPct', label: 'SHRT%' },
      { key: 'maxDrawdownPct', label: 'MDD%' },
      { key: 'avgHoldHours', label: 'HOLD_H' },
    ];

    console.log(
      `=== Zero-Lookahead Backtest: ${symbol} (${report.source}) | ${report.bars5m} 5m | ${report.bars1d} 1d | ${report.spanDays}d | slip ${slippageBps}bps/leg ===`,
    );
    console.log(`Window: ${report.first5mUtc} .. ${report.last5mUtc} (eval from ${report.evalStartUtc})`);
    console.log(`Large gaps (>4d): ${largeGaps.length === 0 ? 'none' : JSON.stringify(largeGaps)}`);
    console.log(`Signals replayed: ${report.signalCount} (TREND: ${dedupedSignals.filter(s => s.kind.startsWith('TREND_')).length}, ENTRY: ${entrySigs.length})\n`);

    console.log('--- Forward Return Audit: ALL Signals by Kind ---');
    console.log(fmtTable(forwardByKind, fwdCols));
    console.log('\n--- Forward Return Audit: ENTRY by Session ---');
    console.log(fmtTable(forwardEntryBySession, fwdCols));
    console.log('\n--- Forward Return Audit: ENTRY by Trigger ---');
    console.log(fmtTable(forwardEntryByTrigger, fwdCols));
    console.log('\n--- Forward Return Audit: ENTRY by Daily Bias Alignment ---');
    console.log(fmtTable(forwardEntryByDaily, fwdCols));
    console.log('\n--- Forward Return Audit: ENTRY by 1H ADX ---');
    console.log(fmtTable(forwardEntryByAdx, fwdCols));

    console.log('\n--- FULL PERIOD Strategy Comparison (Next-Bar Open, Stop-First) ---');
    console.log(fmtTable(report.strategies, stratCols));
    console.log('\nExit reasons:');
    for (const s of report.strategies) {
      console.log(`  ${s.name}: ${JSON.stringify(s.exitReasons)}`);
    }

    if (report.split) {
      console.log(`\n--- H1 In-Sample (${report.split.h1Range}) ---`);
      console.log(fmtTable(report.split.h1, stratCols));
      console.log(`\n--- H2 Out-of-Sample (${report.split.h2Range}) ---`);
      console.log(fmtTable(report.split.h2, stratCols));
    }

    const prod = fullResults[0];
    if (prod && prod.rawTrades.length > 0) {
      const qRows = [0, 1, 2, 3].map((qi) => {
        const qStart = Date.UTC(2026, qi * 3, 1);
        const qEnd = Date.UTC(2026, (qi + 1) * 3, 1);
        const s = summarizeTrades(prod.rawTrades.filter((t) => t.entryTs >= qStart && t.entryTs < qEnd));
        return { name: `2026-Q${qi + 1}`, ...s };
      });
      console.log('\n--- 0_BASELINE_1H_EXIT Quarterly Breakdown ---');
      console.log(fmtTable(qRows, stratCols));
    }
  }
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
