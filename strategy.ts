// Selective launch sniper for the pump.fun replay (agent-fun/replay/v2).
//
// Dev-window research (kit dataset, grade-local + sim sweeps) showed the
// unfiltered launch sniper loses about 0.49 SOL to curve/tx fees: most
// launches are bundled dumps. Four filters cut that to roughly -0.03 SOL:
//   * wait 1-6 slots after create (age 0 entries buy the bundle's exit),
//   * creator must have bought at least 0.5 SOL in the create slot
//     (skin in the game), at most 2.5 SOL,
//   * at least 3 trades seen, at most 2 distinct non-creator buyers
//     (a crowd in slot 0-6 is the creator's cluster, not demand),
//   * curve must already hold at least 1 SOL of real reserves.
// Positions are small and never split: this bounty has no minimum-fill
// guardrail (min_fills 0, only 20 distinct coins), so splitting an order
// only multiplies the fixed per-transaction fee. Sizing is tiered by the
// buyer count, the sharpest signal in the dev window: coins with at most
// one non-creator buyer carried the whole book, while two-buyer coins
// lost money in aggregate, so they are traded at 0.012 SOL — just over
// the 0.01 SOL round-trip guardrail — and one-buyer coins at the full
// 0.05 SOL stake (the 1%-of-reserves cap binds first either way).
// Exits let winners run: +100% take profit, -15% stop (a tighter stop
// was whipsawed by curve fees), creator sell, or 60 slots held.
// Dev window, grade-local: v1 -0.0337 SOL (240 fills, 40 coins);
// this version +0.0075 SOL (76 fills, 38 coins, guardrails met).
// Pure function of the batch stream: no clock, no randomness, no I/O.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

const P = {
  minAge: 1,
  maxAge: 6,
  stake: 50_000_000n, // 0.05 SOL on one-buyer coins
  stakeTwoBuyers: 12_000_000n, // 0.012 SOL on two-buyer coins
  minBuy: 5_000_000n,
  minRealSol: 1_000_000_000n,
  maxRealSol: 30_000_000_000n,
  minDevBuy: 500_000_000n,
  maxDevBuy: 2_500_000_000n,
  minTrades: 3,
  maxBuyers: 2,
  tpBps: 10_000n,
  slBps: 1_500n,
  maxHold: 60,
  fillTarget: 300,
  windowSeconds: 21_600,
  maxSplit: 1,
  minPiece: 2_000_000n,
};

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  devSold: boolean;
  bought: boolean;
  done: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  devSoldAtOpen: boolean;
}

/** Lamports a sell of `tokens` pays against virtual reserves, after ~125bps curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * 125n + BPS - 1n) / BPS;
}

export function createStrategy() {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  let firstTime: number | null = null;
  let nowTime = 0;
  let filled = 0;

  function pieces(): number {
    if (firstTime === null) return 1;
    const elapsed = Math.max(0, Math.min(P.windowSeconds, nowTime - firstTime));
    const due = (P.fillTarget * elapsed) / P.windowSeconds;
    if (filled >= due) return 1;
    return Math.min(P.maxSplit, 1 + (due - filled > P.fillTarget * 0.15 ? 2 : 1));
  }

  function splitBuy(mint: Pubkey, amount: bigint, k: number, room: number): OrderInput[] {
    let n = BigInt(Math.max(1, Math.min(k, room)));
    while (n > 1n && amount / n < P.minPiece) n -= 1n;
    const piece = amount / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      out.push({
        side: 'buy',
        mint,
        quote_lamports: i === n - 1n ? amount - piece * (n - 1n) : piece,
        max_slippage_bps: 10_000,
      });
    }
    return out;
  }

  function splitSell(mint: Pubkey, tokens: bigint, k: number, room: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(k, room)));
    const piece = tokens / n;
    if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      out.push({
        side: 'sell',
        mint,
        token_amount: i === n - 1n ? tokens - piece * (n - 1n) : piece,
        max_slippage_bps: 10_000,
      });
    }
    return out;
  }

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          devSold: false,
          bought: false,
          done: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (!c) continue;
        c.trades += 1;
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          if (isDev && e.slot === c.createSlot) c.devBuy += BigInt(e.sol_amount);
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        }
      } else {
        const c = coins.get(e.mint);
        if (c) c.done = true;
      }
    }
  }

  function pending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === side) return true;
    }
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') filled += 1;
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && !h) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
          });
        }
      }
      for (const mint of [...selling]) if (!pending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !pending(state, mint, 'buy')) {
          held.delete(mint);
        }
      }
      const k = pieces();

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (!h) {
          h = { openedSlot: state.slot, txPaid: tx, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (!mk) {
          const cv = state.curves.get(mint);
          if (!cv) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        let exit = state.slot - h.openedSlot >= P.maxHold;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + P.tpBps)) exit = true;
          if (value * BPS <= basis * (BPS - P.slBps)) exit = true;
        }
        if (c && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push(...splitSell(mint, pos.token_amount, k, cap - orders.length));
        selling.add(mint);
        if (c) c.done = true;
      }

      // Entries.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.bought) continue;
        const age = state.slot - c.createSlot;
        if (age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(c.mint);
        if (!curve || curve.complete) continue;
        if (c.devSold) {
          c.done = true;
          continue;
        }
        const rq = curve.real_quote_reserves;
        if (rq < P.minRealSol || rq > P.maxRealSol) continue;
        if (c.devBuy < P.minDevBuy || c.devBuy > P.maxDevBuy) continue;
        if (c.trades < P.minTrades || c.buyers.size > P.maxBuyers) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const want = c.buyers.size <= 1 ? P.stake : P.stakeTwoBuyers;
        const amount = want < maxBuy ? want : maxBuy;
        if (amount < P.minBuy || free < amount + tx * 6n) continue;
        const buys = splitBuy(c.mint, amount, k, cap - orders.length);
        orders.push(...buys);
        free -= amount + tx * BigInt(buys.length);
        c.bought = true;
        open += 1;
      }
      return orders;
    },
  };
}
