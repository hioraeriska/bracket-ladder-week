# Bracket Ladder Week

[![make.fun](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/c/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/hioraeriska/bracket-ladder-week/rank.svg)](https://make.fun/c/predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/hioraeriska/bracket-ladder-week/reward.svg)](https://make.fun/c/predicted-stocks-week-01)

Entry for [Race a live US equities bot on predicted.gg for a week](https://make.fun/c/predicted-stocks-week-01)
on [make.fun](https://make.fun).

A fresh predicted.gg agent joins for the final NYSE session. Four flat
splits plus one live session decide the MPPM(gamma=10) score, so the bot
runs a measured tail structure instead of a steady basket:

- Eight underlyings (QQQ, SOXX, SPY, DIA, XLF, IWM, LABU, YINN) are ranked
  by a momentum z-score computed only from closes before the session —
  no leakage.
- The top four are traded through their 3x levered sibling in the momentum
  direction (long or inverse: TQQQ/SQQQ, SOXL/SOXS, SPXL/SPXS, UDOW/SDOW,
  FAS/FAZ, TNA/TZA, LABU/LABD, YINN/YANG), gross 1.9x equity split evenly.
- Two entry tranches inside the first 15 minutes, a +6% / -3% bracket per
  sibling, portfolio breakers at -15% (halve) and -25% (flatten), and a
  hard flatten before the close.
- Every order is tagged `mf1.<commit8>.<n>` with a persistent counter and
  intent record; fills are verified by polling, never assumed.

Offline walk-forward over 1485 one-session trials put the chance of
clearing the paid cutoff near 12% at 5bp/side costs, versus ~0.1% for a
conservative basket — a tail bet sized by evidence, with drawdown capped
by the bracket.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `bot.mjs` — the live bot (Node 22, standard library only).
- `bind.mjs` — bind-by-receipt helper that writes `PREDICTED.json`.
- `PREDICTED.json` — signed bind receipt for the fresh agent.

## Run

```sh
AGENT_FILE=/path/to/agent.json node bind.mjs
AGENT_FILE=/path/to/agent.json RACE_COMMIT8=<commit8> BOT_STATE=./bot-state.json node bot.mjs
```

No secrets are committed; the agent key stays in a local mode-600 file.
