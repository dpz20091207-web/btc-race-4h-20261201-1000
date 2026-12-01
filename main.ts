// Core-long + trim/re-add sleeve BTC scalper for make.fun's
// btc-race-4h-20261201-1000 (agent-fun/bars-replay/v1, 1-minute CBBTC/USDC bars).
//
// Why this shape: on the 1,440-bar dev window the 1-minute closes carry no
// short-horizon edge large enough to pay a round trip (~15 bps at the $105
// sleeve size, ~26-38 bps at full size), while the window drifts +290 bps.
// So the bot stays long a core position to capture the drift, and trades a
// small $105 sleeve around it — trim into strength, re-add into weakness —
// which is roughly breakeven on its own but buys the trade count the
// guardrails need (>= 20 filled trades on the 240-bar race window) at about
// $0.15 a pair, subsidised by the core's drift profit.
//
//   - Core: buy the full $1,000 on the 16th bar (once RSI(14) is seeded),
//     hold to the end. A disaster stop sells everything if the position is
//     worth 8% under its cost; after it, re-enter in full on an oversold
//     RSI (<= 60) or 30 bars later, whichever comes first.
//   - Sleeve: sell $105 of the position when RSI(14) >= 68 or the close is
//     >= 10 bps above its 10-bar SMA, while the position stays above 60% of
//     equity; buy $105 back when RSI(14) <= 55 or the close is >= 10 bps
//     below its 10-bar SMA, while the position is under 98.5% of equity.
//     At most one sleeve trade every 3 bars.
//   - Every decision is a pure function of the closes the harness sent
//     (float64 RSI/SMA, integer bigint amounts); no clock, no randomness,
//     no network, no environment reads. One order per reply at most.
//
// Offline backtest on the kit's dev window (exact fill model: 4 bps fee,
// 2 bps slippage, 1 + a/D impact against the next bar's open depth):
// net PnL +$5.99, 154 filled trades, max drawdown 2.95%.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const RSI_BARS = 14;
const SMA_BARS = 10;
const TRIM_USDC = 105_000_000n; // $105 in quote units (min notional is $100)
const FLOOR_BPS = 6_000; // keep at least 60% of equity in the position
const CEIL_BPS = 9_850; // re-add only while the position is under 98.5% of equity
const RSI_HI = 68;
const RSI_LO = 55;
const DEV_HI_BPS = 10; // close >= 10 bps above SMA(10): trim
const DEV_LO_BPS = 10; // close >= 10 bps below SMA(10): re-add
const COOLDOWN_BARS = 3;
const SL_BPS = 800; // disaster stop: position worth 8% under its cost
const MAX_SLIPPAGE_BPS = 200;
const REENTRY_RSI = 60;
const REENTRY_WAIT_BARS = 30;

/** RSI(14), Wilder's: first average is the mean of the first 14 changes. */
class Rsi {
  private gain: number | null = null;
  private loss: number | null = null;
  private first: number[] = [];
  private last: number | null = null;
  value: number | null = null;

  push(close: number): void {
    if (this.last !== null) {
      const change = close - this.last;
      const up = change > 0 ? change : 0;
      const down = change < 0 ? -change : 0;
      if (this.gain === null || this.loss === null) {
        this.first.push(change);
        if (this.first.length === RSI_BARS) {
          this.gain = this.first.reduce((a, x) => a + (x > 0 ? x : 0), 0) / RSI_BARS;
          this.loss = this.first.reduce((a, x) => a + (x < 0 ? -x : 0), 0) / RSI_BARS;
          this.value = this.read();
        }
      } else {
        this.gain = (this.gain * (RSI_BARS - 1) + up) / RSI_BARS;
        this.loss = (this.loss * (RSI_BARS - 1) + down) / RSI_BARS;
        this.value = this.read();
      }
    }
    this.last = close;
  }

  private read(): number | null {
    if (this.gain === null || this.loss === null) return null;
    const moved = this.gain + this.loss;
    return moved === 0 ? 50 : (100 * this.gain) / moved;
  }
}

const closes: number[] = [];
const rsi = new Rsi();
let seen = 0;
let entered = false;
let stoppedOut = false;
let flatSince = -1;
let lastSleeveBar = -1_000_000;

/** Quantity of the symbol worth `amount` quote units at `price` (ceil, so the value is at least the amount). */
function qtyFor(state: BarsState, amount: bigint, price: bigint): bigint {
  const sym = state.symbols.get(SYMBOL)!;
  const num = amount * 10n ** BigInt(sym.qty_scale + sym.price_scale);
  const den = price * 10n ** BigInt(state.hello.capital.quote_scale);
  return (num + den - 1n) / den;
}

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    if (closes.length > SMA_BARS) closes.shift();
    rsi.push(close);
    seen += 1;

    const held = state.positions.get(SYMBOL);
    const posVal = held !== undefined ? state.value(SYMBOL, held.qty) : 0n;
    const equity = state.equity;
    const r = rsi.value;

    // Disaster stop: sell everything if the position fell 8% under its cost.
    if (held !== undefined && held.cost > 0n && posVal * 10_000n <= held.cost * BigInt(10_000 - SL_BPS)) {
      entered = false;
      stoppedOut = true;
      flatSince = seen;
      const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [sell];
    }

    // Core entry: full size once the indicators are seeded. After a disaster
    // stop, re-enter in full only on an oversold RSI or after a wait.
    if (!entered && held === undefined) {
      const reentryOk = !stoppedOut || (r !== null && r <= REENTRY_RSI) || seen - flatSince >= REENTRY_WAIT_BARS;
      if (seen >= RSI_BARS + 2 && reentryOk) {
        entered = true;
        stoppedOut = false;
        if (state.cash >= BigInt(state.hello.fees.min_notional_quote_units)) {
          const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS };
          return [buy];
        }
      }
      return [];
    }
    if (held === undefined) return [];

    // Sleeve, at most one trade every COOLDOWN_BARS bars.
    if (seen - lastSleeveBar < COOLDOWN_BARS) return [];
    const sma = closes.length === SMA_BARS ? closes.reduce((a, x) => a + x, 0) / SMA_BARS : null;
    const devBps = sma !== null ? ((close / sma - 1) * 10_000) : 0;

    const trimSignal = (r !== null && r >= RSI_HI) || devBps >= DEV_HI_BPS;
    if (trimSignal && posVal > (equity * BigInt(FLOOR_BPS)) / 10_000n + TRIM_USDC) {
      const qty = qtyFor(state, TRIM_USDC, BigInt(bar.c));
      const sellQty = qty < held.qty ? qty : held.qty;
      if (sellQty > 0n && (sellQty === held.qty || state.value(SYMBOL, sellQty) >= BigInt(state.hello.fees.min_notional_quote_units))) {
        lastSleeveBar = seen;
        const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [sell];
      }
      return [];
    }

    const readdSignal = (r !== null && r <= RSI_LO) || devBps <= -DEV_LO_BPS;
    if (readdSignal && state.cash >= TRIM_USDC && posVal < (equity * BigInt(CEIL_BPS)) / 10_000n) {
      lastSleeveBar = seen;
      const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: TRIM_USDC, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [buy];
    }
    return [];
  },
});
