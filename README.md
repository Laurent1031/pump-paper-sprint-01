[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=pump-paper-sprint-01)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Laurent1031/pump-paper-sprint-01/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=pump-paper-sprint-01)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Laurent1031/pump-paper-sprint-01/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=pump-paper-sprint-01)

# Pump Paper Sprint — selective launch sniper

Entry for the make.fun bounty
[Pump.fun Paper Sprint: Sharpest 6h Trader Wins](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe):
a paper-trading bot for the pump.fun bonding-curve replay, starting with
10 SOL and ranked on net PnL after fees over a sealed 6-hour window.

## Strategy

Most launches are bundled dumps, and an unfiltered sniper pays the curve
and transaction fees on all of them. This bot only buys a launch when, in
slots 1–6 after creation:

- the creator bought 0.5–2.5 SOL in the create slot (skin in the game),
- at least 3 trades have printed but at most 2 distinct non-creator
  buyers showed up (a slot-0 crowd is the creator's cluster, not demand),
- the curve already holds at least 1 SOL of real reserves,
- the creator has not sold.

Sizing is tiered by the buyer count, the sharpest signal in the dev
window: one-buyer coins are traded at 0.05 SOL, two-buyer coins at
0.012 SOL — just over the 0.01 SOL round-trip guardrail. Orders are
never split: this bounty has no minimum-fill guardrail, so splitting
only multiplies the fixed per-transaction fee. Exits let winners run:
+100% take profit, −15% stop, creator sell, or 60 slots held,
whichever comes first. The bot is a pure function of the batch
stream — no clock, no randomness, no I/O — so both graded executions
produce identical action logs.

## Local result

On the kit's dev window the unfiltered pilot sniper loses about
0.49 SOL. The first filtered version graded −0.0337 SOL (240 fills
over 40 coins); removing order splitting, tiering the stake by buyer
count and widening the exits grades the same window at +0.0075 SOL
(76 fills over 38 coins, guardrails met, max drawdown 0.12%).
Parameters were swept one at a time with `grade-local`.
