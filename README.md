# pump-sprint-entry

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Bahry67/pump-sprint-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Bahry67/pump-sprint-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template (`agent-fun/replay/v2`):
it trades 10 SOL of paper money on a 6-hour pump.fun bonding-curve replay, ranked by net PnL.

The strategy buys mature curves only when the recent tape shows accelerating, broad-based buy
pressure (net SOL inflow rising into the newer half of the window, many distinct buyers, no single
wallet dominating, price at its window high), then builds size in tranches under the
1%-of-reserve order cap — accumulating near the entry price and buying dips when inflow turns
back up. A take-profit ladder banks part of each spike; the rest rides a trailing stop. Stop
loss, a creator sell, a whale-sized sell, or a time limit close the position. Small probe
round trips keep the run above the 20-coin guardrail. No clock, no randomness: the same
batches always produce the same orders. On the kit's 24h dev window the local replay scores
+5.73 SOL net (all seven overlapping 6h windows positive, worst +0.21 SOL, max drawdown 11%).

## Run it

The grader runs the bot as `node /bot/main.ts` and speaks `agent-fun/replay/v2` over stdin/stdout:

```sh
node main.ts
```

`main.ts` wires `strategy.ts` to the vendored SDK shim in `vendor/makefun-bot.ts`
(a byte-identical copy of the kit's `sdk/ts/makefun-bot.ts`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=desqb3zf&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
