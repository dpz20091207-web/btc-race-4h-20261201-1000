# btc-race-4h-20261201-1000-entry

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/dpz20091207-web/btc-race-4h-20261201-1000-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/dpz20091207-web/btc-race-4h-20261201-1000-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A core-long + trim/re-add sleeve BTC trading bot for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty ($100 in USDC). It trades Coinbase Wrapped BTC (CBBTC) against USDC on replayed 1-minute bars, long only, starting from 1,000 USDC of paper money.

Strategy: 1-minute closes carry no short-horizon edge big enough to pay a round trip (~15 bps at the $105 sleeve size), while the dev window drifts +290 bps — so the bot holds a core long position to capture the drift, and trades a small $105 sleeve around it (trim when RSI(14) >= 68 or the close is >= 10 bps above its 10-bar SMA, re-add when RSI <= 55 or the close is >= 10 bps below it, at most one sleeve trade every 3 bars, position kept above 60% of equity). A disaster stop sells everything if the position falls 8% under its cost. Deterministic: every decision is a pure function of the closes the harness sent — no clock, no randomness, no network.

Dev window (kit, local grade): net PnL **+$5.99 USDC** (offline backtest with the exact fill model), 158 trades, max drawdown 2.95%.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 (newline-delimited JSON on stdin/stdout) via the vendored `vendor/makefun-bars.ts` shim (a byte-identical copy of the kit's `sdk/makefun-bars.ts`). Grade it locally from the unpacked kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process --worktree
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=2mtm2bhn&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
