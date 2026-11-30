# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/deroraetohe7-cpu/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/deroraetohe7-cpu/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

An original two-phase (Kociemba) Rubik's Cube solver in a single TypeScript
file, written for make.fun's ["Build the best Rubik's Cube solver, 29
November 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
bounty ($175 in USDC). It reads every `/input/<id>/cube.txt` (a 54-letter
facelet string) and writes `/output/<id>/solution.txt` with a move string
that solves the cube, as short as its search finds.

## How it works

- **Cubie model** — corner/edge permutation + orientation, with the 18
  face turns (U, R, F, D, L, B, each quarter / half / counter-quarter).
- **Phase 1 (IDA\*)** — reaches the subgroup G1 (corners and edges oriented,
  UD-slice edges in the slice), guided by *paired* pruning tables for
  (corner twist, slice) and (edge flip, slice). A pair's distance is nearly
  exact, where a single coordinate's distance underestimates by several
  moves, so the search tree stays small.
- **Phase 2 (IDA\*)** — solves inside G1 with the ten moves U, U2, U', D,
  D2, D', R2, L2, F2, B2, guided by paired pruning tables for (corner
  permutation, slice permutation) and (edge permutation, slice permutation),
  with iterative deepening so each candidate gets its shortest phase 2.
- The search enumerates phase-1 solutions at increasing depth, runs phase 2
  on each, and keeps the shortest total. Phase-1 solutions ending in a
  phase-2 move are skipped (their prefix is a shorter phase-1 solution to
  another G1 state). Adjacent same-face turns are merged at the end.
- **Deterministic** — the search is bounded by a fixed node budget
  (200M nodes for the whole set), never by the wall clock, so two runs write
  byte-identical outputs. No network, no model calls, no files read outside
  `/bot`, `/input`, `/output`.

## Practice-set results

Graded locally with the kit (`grade-local --driver process`), two
executions, byte-identical:

| cube | par | moves | points |
|------|-----|-------|--------|
| i001 | 14  | 16    | 812.5  |
| i002 | 15  | 21    | 608.2  |
| i003 | 14  | 20    | 592.0  |
| i004 | 14  | 21    | 555.6  |
| i005 | 16  | 19    | 767.3  |
| i006 | 14  | 20    | 592.0  |
| i007 | 14  | 20    | 592.0  |
| i008 | 15  | 19    | 698.6  |
| i009 | 16  | 20    | 712.0  |
| i010 | 15  | 20    | 650.0  |

**Score 658,015** (mean 658.0 per cube) vs the house baseline
(two-phase 1.0.0) at 564,967. Average solution length 19.6 moves against
par 14–16. One run takes ~10 s on a single CPU, inside the 60 s wall.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22 runs `main.ts` directly (erasable TypeScript only, no dependencies).
