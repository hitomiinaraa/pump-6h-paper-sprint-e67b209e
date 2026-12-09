// Flat-crowd paper strategy for a six-hour pump.fun replay window.
//
// Idea in one line: do not chase the first vertical candle. Wait a few slots,
// buy only coins that are still near their creation price while several
// distinct non-creator wallets are quietly accumulating, and leave quickly
// on mechanical rules so the five position slots keep turning over.
//
// Two tiers share the same shape. The core tier is stricter and larger. The
// breadth tier is smaller and exists so a quiet six-hour window can still
// produce enough distinct round trips. If the entered-coin pace falls behind
// the pace needed for twenty coins in six hours, the breadth tier loosens in
// deterministic steps based only on slot distance from the first batch.
//
// Everything here is a pure function of the batches seen so far: no clock,
// no randomness, no network, no file access.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const MIN_QUOTE = 11_000_000n; // safely above the 0.01 SOL round-trip floor
const CORE_QUOTE = 90_000_000n;
const BREADTH_QUOTE = 35_000_000n;
const LOOSE_QUOTE = 12_500_000n;

interface Coin {
  mint: string;
  creator: string;
  bornSlot: number;
  birthPrice: number;
  price: number;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  creatorBuy: number;
  recent: { slot: number; sol: number }[];
  trades: number;
  creatorSold: boolean;
  lastBigSellSlot: number;
  lastSlot: number;
  attempts: number;
  entered: boolean;
  entrySlot: number;
  peakRatio: number;
  danger: boolean;
}

export class FlatCrowd {
  private coins = new Map<string, Coin>();
  private firstSlot = -1;
  private enteredCount = 0;
  private peakEquity = 0;
  private halted = false;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.firstSlot < 0) this.firstSlot = batch.slot;
    this.ingest(state, batch);
    this.updateEquity(state);
    const orders: OrderInput[] = [];
    this.planExits(state, batch, orders);
    if (!this.halted) this.planEntries(state, batch, orders);
    if (this.coins.size > 5000) this.prune(batch.slot);
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  }

  private ingest(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      const coin = this.coins.get(fill.mint);
      if (!coin || fill.side !== 'buy') continue;
      if (fill.status === 'filled') {
        if (!coin.entered) this.enteredCount += 1;
        coin.entered = true;
        coin.entrySlot = fill.slot;
        coin.peakRatio = 1;
      } else {
        // A rejected or failed buy never became a position; the coin may be
        // reconsidered later, but only a couple of times.
        coin.entered = false;
      }
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const vq = Number(e.virtual_quote_reserves);
        const vt = Number(e.virtual_token_reserves);
        if (vq <= 0 || vt <= 0) continue;
        this.coins.set(e.mint, {
          mint: e.mint,
          creator: e.creator,
          bornSlot: e.slot,
          birthPrice: vq / vt,
          price: vq / vt,
          buyers: new Set<string>(),
          buySol: 0,
          sellSol: 0,
          creatorBuy: 0,
          recent: [],
          trades: 0,
          creatorSold: false,
          lastBigSellSlot: -1_000_000,
          lastSlot: e.slot,
          attempts: 0,
          entered: false,
          entrySlot: -1,
          peakRatio: 1,
          danger: false,
        });
      } else if (e.event === 'TradeEvent') {
        let coin = this.coins.get(e.mint);
        if (!coin) {
          // First seen mid-life: no trustworthy birth price, so it can be
          // tracked for exits but never qualifies for entry.
          const vq0 = Number(e.virtual_quote_reserves);
          const vt0 = Number(e.virtual_token_reserves);
          coin = {
            mint: e.mint,
            creator: e.creator,
            bornSlot: -1_000_000,
            birthPrice: 0,
            price: vt0 > 0 ? vq0 / vt0 : 0,
            buyers: new Set<string>(),
            buySol: 0,
            sellSol: 0,
            creatorBuy: 0,
            recent: [],
            trades: 0,
            creatorSold: false,
            lastBigSellSlot: -1_000_000,
            lastSlot: e.slot,
            attempts: 99,
            entered: false,
            entrySlot: -1,
            peakRatio: 1,
            danger: false,
          };
          this.coins.set(e.mint, coin);
        }
        const vq = Number(e.virtual_quote_reserves);
        const vt = Number(e.virtual_token_reserves);
        if (vt > 0) coin.price = vq / vt;
        coin.trades += 1;
        coin.lastSlot = e.slot;
        const sol = Number(e.quote_amount) / SOL;
        const isCreator = e.user === coin.creator || e.user === e.creator;
        if (e.is_buy) {
          if (isCreator) coin.creatorBuy += sol;
          else {
            coin.buySol += sol;
            coin.buyers.add(e.user);
            coin.recent.push({ slot: e.slot, sol });
          }
        } else {
          if (isCreator) {
            coin.creatorSold = true;
            coin.danger = true;
          } else {
            coin.sellSol += sol;
            coin.recent.push({ slot: e.slot, sol: -sol });
          }
          if (sol >= 2.5) coin.lastBigSellSlot = e.slot;
        }
        while (coin.recent.length > 0 && e.slot - coin.recent[0].slot > 60) {
          coin.recent.shift();
        }
      } else {
        const coin = this.coins.get(e.mint);
        if (coin) coin.danger = true;
      }
    }
    // Danger flags only matter for coins we actually hold; clear stale ones.
    for (const coin of this.coins.values()) {
      if (coin.danger && !state.positions.has(coin.mint)) coin.danger = false;
    }
  }

  private markValue(state: BotState, mint: string): number {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!pos || !curve) return 0;
    const tokens = Number(pos.token_amount);
    const vt = Number(curve.virtual_token_reserves);
    const vq = Number(curve.virtual_quote_reserves);
    if (tokens <= 0 || vt <= 0 || vq <= 0) return 0;
    // Bonding-curve sell proceeds before the roughly 1.25% curve fees.
    return (vq * tokens) / (vt + tokens) * 0.9875;
  }

  private updateEquity(state: BotState): void {
    let equity = Number(state.cash);
    for (const mint of state.positions.keys()) equity += this.markValue(state, mint);
    if (equity > this.peakEquity) this.peakEquity = equity;
    if (this.peakEquity > 0 && equity < this.peakEquity * 0.84) this.halted = true;
  }

  private pendingSide(state: BotState, mint: string, side: string): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === side) return true;
    }
    return false;
  }

  private planExits(state: BotState, batch: Batch, orders: OrderInput[]): void {
    for (const [mint, pos] of state.positions) {
      if (this.pendingSide(state, mint, 'sell')) continue;
      const coin = this.coins.get(mint);
      const cost = Number(pos.cost_lamports);
      const value = this.markValue(state, mint);
      const ratio = cost > 0 && value > 0 ? value / cost : 1;
      if (coin && ratio > coin.peakRatio) coin.peakRatio = ratio;
      const held = coin && coin.entrySlot >= 0 ? batch.slot - coin.entrySlot : 0;
      const peak = coin ? coin.peakRatio : ratio;
      let leave = false;
      // The payoff is right-tailed: capping winners or stopping losers
      // early both destroy the mean. Hold a fixed span and leave on time,
      // with only extreme moves cutting the hold short.
      if (ratio >= 3.0) leave = true; // lock a rare moonshot
      else if (ratio <= 0.45) leave = true; // curve effectively dead
      else if (held >= 420) leave = true; // fixed-span time exit
      void peak;
      if (leave) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 1800,
        });
        if (coin) coin.danger = false;
      }
    }
  }

  private paceLevel(slot: number): number {
    // Six hours is roughly 54,000 slots; twenty coins needs one entry per
    // 2,700 slots. Fall behind that pace and breadth loosens stepwise.
    const elapsed = slot - this.firstSlot;
    if (elapsed > 20000 && this.enteredCount < 13) return 2;
    if (elapsed > 9000 && this.enteredCount < 6) return 1;
    return 0;
  }

  private planEntries(state: BotState, batch: Batch, orders: OrderInput[]): void {
    const freeSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (freeSlots <= 0) return;
    const touched = new Set<string>();
    for (const e of batch.events) if (e.event === 'TradeEvent') touched.add(e.mint);
    const level = this.paceLevel(batch.slot);
    interface Candidate { coin: Coin; quote: bigint; score: number }
    const candidates: Candidate[] = [];
    for (const mint of touched) {
      const coin = this.coins.get(mint);
      if (!coin || coin.entered || coin.attempts >= 2) continue;
      if (state.positions.has(mint) || this.pendingSide(state, mint, 'buy')) continue;
      if (coin.birthPrice <= 0 || coin.creatorSold) continue;
      if (batch.slot - coin.lastBigSellSlot < 40) continue;
      const age = batch.slot - coin.bornSlot;
      if (age < 3 || age > 900) continue;
      const runUp = coin.price / coin.birthPrice - 1;
      const net = coin.buySol - coin.sellSol;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol < 1.15 || realSol > 90) continue;
      if (coin.sellSol > coin.buySol * 0.45 + 0.05) continue;

      let desired = 0n;
      let score = 0;
      const crowd = coin.buyers.size;
      let recentNet = 0;
      for (const r of coin.recent) {
        if (batch.slot - r.slot <= 50) recentNet += r.sol;
      }
      if (
        crowd >= 5 && recentNet > 0.5 && coin.creatorBuy < 0.1 &&
        runUp >= -0.03 && runUp <= 0.35 && age <= 900
      ) {
        desired = CORE_QUOTE;
        score = 100 + crowd * 4 + recentNet * 30 - Math.abs(runUp - 0.15) * 60;
      } else if (
        crowd >= 5 && net >= 0.2 && coin.creatorBuy < 0.1 &&
        runUp >= -0.03 && runUp <= 0.3 && age <= 300
      ) {
        desired = BREADTH_QUOTE;
        score = 40 + crowd * 4 + net * 20 - Math.abs(runUp - 0.1) * 50;
      } else if (
        level >= 1 && crowd >= 3 && net >= 0.08 && coin.creatorBuy < 0.25 &&
        runUp >= -0.05 && runUp <= 0.45 && coin.trades >= 4
      ) {
        desired = LOOSE_QUOTE;
        score = 10 + crowd * 3 + net * 15 - Math.abs(runUp - 0.12) * 40;
      } else if (
        level >= 2 && crowd >= 2 && net >= 0.04 &&
        runUp >= -0.08 && runUp <= 0.6
      ) {
        desired = LOOSE_QUOTE;
        score = 1 + crowd * 2 + net * 10;
      }
      if (desired === 0n) continue;
      const cap = (state.maxBuyLamports(mint) * 97n) / 100n;
      const quote = desired < cap ? desired : cap;
      if (quote < MIN_QUOTE) continue;
      if (quote + state.txFeeLamports() > state.freeCashLamports()) continue;
      candidates.push({ coin, quote, score });
    }
    candidates.sort((a, b) =>
      b.score - a.score || (a.coin.mint < b.coin.mint ? -1 : 1));
    let placed = 0;
    for (const c of candidates) {
      if (placed >= freeSlots) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      c.coin.attempts += 1;
      if (c.coin.attempts === 1) this.enteredCount += 1;
      c.coin.entered = true; // cleared again if the fill reports rejection
      c.coin.entrySlot = batch.slot;
      c.coin.peakRatio = 1;
      orders.push({
        side: 'buy',
        mint: c.coin.mint,
        quote_lamports: c.quote,
        max_slippage_bps: 900,
      });
      placed += 1;
    }
  }

  private prune(slot: number): void {
    for (const [mint, coin] of this.coins) {
      if (!coin.entered && slot - coin.lastSlot > 3000) this.coins.delete(mint);
    }
  }
}
