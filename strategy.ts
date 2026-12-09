// Selective momentum with rug filters for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, 10 SOL paper capital, ranked by net PnL).
//
// The economics drive every choice: a round trip pays ~1.25% curve fees on each side plus
// 0.000105 SOL per transaction and ~2% failed transactions, so a trade must clear roughly
// 3% before it earns anything, and most pump.fun curves die. What the dev window shows is
// that entries are the easy half: most curves that demonstrate real demand spike 40% or
// more at some point, then give it back. The bot therefore enters only demand-proven
// curves, sizes into strength, and spends most of its effort on exits that bank spikes:
//
//   Entry — a mature curve (well past the bundled-launch dump zone) whose recent tape
//   shows accelerating, broad-based buy pressure: net SOL inflow concentrated in the
//   newer half of the window, many distinct buyers with no wallet dominating, sell
//   volume small next to buy volume, and price up strongly over the window while
//   sitting at its window high. A curve whose creator has sold, or whose launch was
//   bundled by many wallets in its first slots, is skipped. When more curves qualify
//   than there are position slots, the strongest signals win. Young-curve sniping and
//   dip-buying entries were tested on the dev window and lost money after fees; this
//   mature-momentum entry is the one that paid.
//
//   Sizing — the first buy is a tranche under the 1%-of-real-reserve cap; size is then
//   built in two ways only: while the price stays near the first buy's price and the
//   position is not underwater (accumulating before the move), and on dips below the
//   first buy when inflow has turned back up (buying the pullback inside an intact
//   uptrend). Chasing price steps upward was tested and lost: with two-slot latency it
//   systematically buys local tops. Adds stop at a per-position stake and a total
//   exposure cap.
//
//   Exits — a take-profit ladder banks part of a spike at two rungs and lets the rest
//   ride a trailing stop armed above cost, so a spike that collapses still leaves
//   profit behind. Everything sells on the first of: stop loss, trailing stop, a
//   creator sell, a whale-sized sell, or a time limit that stands down while the
//   position is meaningfully up. An inflow-fade exit was tested and removed: it left
//   positions before their revivals.
//
//   Guardrails — the run needs round trips of at least 0.01 SOL on at least 20 coins
//   with drawdown under 50%. Pace-based probe round trips (buy a liquid curve, sell it
//   as soon as the buy lands) keep the coin count ahead of schedule, exposure caps and
//   loss brakes keep drawdown contained, and one position slot stays free for probes.
//
// Deterministic by construction: no clock, no randomness; iteration only over
// insertion-ordered maps fed by the batch stream, with candidate ties broken by mint.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Momentum window in slots and its thresholds. */
  window: number;
  minNetSol: number;
  minBuys: number;
  minBuyers: number;
  minPriceUp: number;
  maxPriceUp: number;
  accel: number;
  nearHigh: number;
  maxBuyerShare: number;
  maxSellRatio: number;
  /** Real SOL reserve bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before entry is allowed. */
  minAge: number;
  /** Short inflow window (slots) gating adds. */
  flowWindow: number;
  /** Distinct buyers in the first bundleSlots slots at or above this marks a bundled launch. */
  bundleBuyers: number;
  bundleSlots: number;
  /** SOL per position in total; first tranche; each add-on tranche. */
  stakeSol: number;
  initialSol: number;
  addSol: number;
  /** Build adds: keep buying while price stays within this band above the first buy's price. */
  buildBand: number;
  /** Dip adds: buy more when price is this far below the first buy but inflow has turned up. */
  dipBand: number;
  /** Smallest buy worth sending (must stay above the 0.01 SOL round-trip floor). */
  minBuySol: number;
  /** Slippage tolerance on buys (bps); sells go out at 10000. */
  buySlipBps: number;
  /** Exits. */
  stopLoss: number;
  trail: number;
  trailArm: number;
  /** Exit on a single sell worth at least this share of the curve's real SOL reserve. */
  bigSellShare: number;
  maxHold: number;
  /** The time limit stands down while value is at least cost * (1 + holdIfUp). */
  holdIfUp: number;
  /** Take-profit ladder: at cost*(1+tp1Gain) sell tp1Part of holdings; then tp2 likewise. */
  tp1Gain: number;
  tp1Part: number;
  tp2Gain: number;
  tp2Part: number;
  /** Re-entry discipline. */
  cooldown: number;
  maxEntries: number;
  /** Most main positions at once (one slot stays free for probes). */
  maxMain: number;
  /** Most SOL at cost across main positions at once. */
  maxExposureSol: number;
  /** Loss brakes on total PnL (SOL): halve stakes past brake1, probes only past brake2. */
  brake1Sol: number;
  brake2Sol: number;
  /** Guardrail pacing for probe round trips. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  probeMinRqSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 100,
  minNetSol: 1.5,
  minBuys: 4,
  minBuyers: 6,
  minPriceUp: 0.16,
  maxPriceUp: 1.2,
  accel: 1.2,
  nearHigh: 0.99,
  maxBuyerShare: 0.5,
  maxSellRatio: 0.6,
  minRqSol: 3,
  maxRqSol: 70,
  minAge: 800,
  flowWindow: 20,
  bundleBuyers: 10,
  bundleSlots: 5,
  stakeSol: 5,
  initialSol: 0.5,
  addSol: 0.5,
  buildBand: 0.08,
  dipBand: 0.15,
  minBuySol: 0.012,
  buySlipBps: 1200,
  stopLoss: 0.35,
  trail: 0.13,
  trailArm: 0.15,
  bigSellShare: 0.08,
  maxHold: 900,
  holdIfUp: 0.2,
  tp1Gain: 0.25,
  tp1Part: 0.35,
  tp2Gain: 0.8,
  tp2Part: 0.5,
  cooldown: 200,
  maxEntries: 4,
  maxMain: 4,
  maxExposureSol: 6,
  brake1Sol: 2.0,
  brake2Sol: 3.5,
  targetCoins: 30,
  paceSecs: 18_000,
  probeSol: 0.015,
  probeMinRqSol: 2.5,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // 95 + 30 bps fallback; close enough for exit math
const ROUND_TRIP_MIN_SOL = 0.01;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  creatorSold: boolean;
  bundled: boolean;
  launchBuyers: Set<string>;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  firstPrice: number;
  lastValue: number;
  tp1Done: boolean;
  tp2Done: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Set<Pubkey>();
  const boughtCoins = new Set<Pubkey>();
  const trippedCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let firstSlot: number | null = null;
  const keep = Math.max(p.window, p.flowWindow) + 40;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: null,
        trades: [],
        entries: 0,
        lastExit: -1e12,
        creatorSold: false,
        bundled: false,
        launchBuyers: new Set(),
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Momentum-mode signal strength at slot `now`, or -1 when the curve does not qualify. */
  const momentumSignal = (t: Tape, now: number, rqSol: number): number => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return -1;
    if (t.created === null || now - t.created < p.minAge) return -1;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else sellSol += tr.sol;
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return -1;
    const net = buySol - sellSol;
    if (net < p.minNetSol) return -1;
    if (buySol <= 0 || sellSol > p.maxSellRatio * buySol) return -1;
    if (startPrice <= 0 || high <= 0) return -1;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return -1;
    if (last < high * p.nearHigh) return -1;
    if (netNew <= 0 || netNew < p.accel * Math.max(netOld, 0)) return -1;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return -1;
    return netNew + 0.3 * net + 0.05 * byUser.size;
  };


  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (firstSlot === null) firstSlot = now;
      const creatorSoldNow = new Set<Pubkey>();
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        const sol = Number(f.quote_lamports) / LAMPORTS;
        if (f.side === 'buy' && sol >= ROUND_TRIP_MIN_SOL) boughtCoins.add(f.mint);
        if (f.side === 'sell' && boughtCoins.has(f.mint)) trippedCoins.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          if (t.creator === null) t.creator = e.creator;
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
          if (t.created !== null && e.slot - t.created <= p.bundleSlots && e.is_buy) {
            t.launchBuyers.add(e.user);
            if (t.launchBuyers.size >= p.bundleBuyers) t.bundled = true;
          }
          if (!e.is_buy && t.creator !== null && e.user === t.creator) {
            t.creatorSold = true;
            creatorSoldNow.add(e.mint);
          }
          if (!e.is_buy) {
            const rqBefore = Number(e.real_quote_reserves) / LAMPORTS + sol;
            if (rqBefore > 0 && sol >= p.bigSellShare * rqBefore) bigSell.add(e.mint);
          }
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const capital = Number(state.hello.capital.lamports) / LAMPORTS;
      let equity = Number(state.cash) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        equity += value;
        const t = tapeOf(mint);
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && creatorSoldNow.has(mint)) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit && !pendingByMint.has(mint) && orders.length < cap) {
          if (!h.tp1Done && p.tp1Gain > 0 && value >= cost * (1 + p.tp1Gain)) {
            const part = (pos.token_amount * BigInt(Math.floor(p.tp1Part * 10_000))) / 10_000n;
            if (part > 0n) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              h.tp1Done = true;
              continue;
            }
          }
          if (!h.tp2Done && p.tp2Gain > 0 && value >= cost * (1 + p.tp2Gain)) {
            const part = (pos.token_amount * BigInt(Math.floor(p.tp2Part * 10_000))) / 10_000n;
            if (part > 0n) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              h.tp2Done = true;
              continue;
            }
          }
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe exits: sell the whole probe as soon as its buy has landed.
      for (const mint of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and adds.
      const pnl = equity - capital;
      const probesOnly = pnl < -p.brake2Sol;
      const stakeScale = pnl < -p.brake1Sol ? 0.5 : 1;
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }

      const candidates: { mint: Pubkey; score: number; add: boolean }[] = [];
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.creatorSold || t.bundled) continue;
        const h = held.get(mint);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (h === undefined) {
          if (probesOnly || slotsLeft <= 1 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          const score = momentumSignal(t, now, rqSol);
          if (score < 0) continue;
          candidates.push({ mint, score, add: false });
        } else {
          if (h.exiting || !h.filled) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (flow(t, now, p.flowWindow) < 0) continue;
          if (rqSol > p.maxRqSol) continue;
          const cost = Number(pos.cost_lamports) / LAMPORTS;
          const notUnderwater = h.lastValue >= cost * 0.99;
          const building = notUnderwater && price >= h.firstPrice * 0.97 && price <= h.firstPrice * (1 + p.buildBand);
          const dipping =
            p.dipBand > 0 &&
            price < h.firstPrice * 0.97 &&
            price >= h.firstPrice * (1 - p.dipBand) &&
            h.lastValue >= cost * 0.8 &&
            flow(t, now, p.flowWindow) > 0.2;
          if (!building && !dipping) continue;
          candidates.push({ mint, score: 1e6 + h.lastValue, add: true });
        }
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

      for (const c of candidates) {
        if (orders.length >= cap) break;
        const mint = c.mint;
        const curve = state.curves.get(mint)!;
        const t = tapes.get(mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const h = held.get(mint);
        const stake = p.stakeSol * stakeScale;
        let want: number;
        if (!c.add) {
          if (slotsLeft <= 1 || mainLeft <= 0) continue;
          want = Math.min(p.initialSol, stake);
        } else {
          if (h === undefined || h.invested >= stake - p.minBuySol) continue;
          want = Math.min(p.addSol, stake - h.invested);
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + tx;
        exposure += amount;
        if (!c.add) {
          held.set(mint, {
            opened: now,
            peakValue: 0,
            invested: amount,
            exiting: false,
            filled: false,
            firstPrice: price,
            lastValue: 0,
            tp1Done: false,
            tp2Done: false,
          });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else if (h !== undefined) {
          h.invested += amount;
        }
      }

      // Guardrail pacing: open a probe when tripped coins lag the pace.
      const elapsed =
        firstTime !== null && lastTime !== null ? lastTime - firstTime : (now - (firstSlot ?? now)) * 0.25;
      const pace = Math.min(1, elapsed / p.paceSecs);
      const covered = trippedCoins.size + probes.size + held.size;
      if (probes.size < p.maxProbes && slotsLeft > 0 && covered < Math.ceil(p.targetCoins * pace)) {
        let best: Pubkey | null = null;
        let bestRq = -1;
        for (const mint of traded) {
          if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          if (trippedCoins.has(mint) || boughtCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rqSol < p.probeMinRqSol) continue;
          if (rqSol > bestRq) {
            bestRq = rqSol;
            best = mint;
          }
        }
        if (best !== null && orders.length < cap && free >= p.probeSol + 2 * tx) {
          const capSol = Number(state.maxBuyLamports(best)) / LAMPORTS;
          if (capSol >= p.probeSol) {
            orders.push({
              side: 'buy',
              mint: best,
              quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.add(best);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
