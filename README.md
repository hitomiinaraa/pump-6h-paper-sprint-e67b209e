# Pump.fun 6H Paper Sprint: Free Entry, Top 10 Paid

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/hitomiinaraa/pump-6h-paper-sprint-e67b209e/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/hitomiinaraa/pump-6h-paper-sprint-e67b209e/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Bounty: https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e

A deterministic paper-trading bot for the six-hour pump.fun replay window,
ranked by net PnL with guardrails of at least twenty coins with a round trip
of at least 0.01 SOL each and maximum drawdown of at most 50%.

## Strategy

The bot waits a few slots after a coin is created instead of sniping the
first candle, because decision latency makes early entries fill after the
move. It buys only coins still near their creation price (roughly flat to
+35%) while several distinct non-creator wallets are accumulating: strong
net non-creator flow over the last fifty slots, almost no creator buying,
no creator sale, and sane real SOL reserves. A core tier sizes up to the
per-order reserve cap; a smaller breadth tier helps a quiet six-hour window
clear the twenty-coin guardrail. If the entered-coin pace falls behind the
pace needed for twenty coins in six hours, entry criteria loosen in
deterministic steps based on slot distance from the first batch.

The payoff of these coins is right-tailed, so exits are deliberately
simple: hold a fixed span of about 420 slots and leave on time, cutting
the hold short only on an extreme gain or a dead curve. Capping winners
or stopping losers early both destroy the mean. One entry per coin. An
equity drawdown kill-switch halts new entries far below the 50% guardrail.
The strategy is a pure function of the event batches: no clock, no
randomness, no network.

## Run

The grader runs the entrypoint directly with Node 22:

    node main.ts

It speaks the agent-fun/replay/v2 protocol on stdin/stdout via the vendored
shim in vendor/makefun-bot.ts. Locally, grade it with the competition kit:

    node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process

## Layout

- main.ts — entrypoint wiring the strategy to the vendored shim
- strategy.ts — the original flat-crowd strategy
- vendor/makefun-bot.ts — byte-identical copy of the kit SDK shim
