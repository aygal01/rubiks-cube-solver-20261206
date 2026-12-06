# Rubik's Cube Solver — make.fun bounty entry

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/aygal01/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/aygal01/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A from-scratch Kociemba two-phase solver for the 3x3x3 cube, written for
[make.fun's "Build the best Rubik's Cube solver" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
(run `rubiks-cube-solver-01-run-20261206`, $150 in USDC).

Referral code: `kids-edukasi`

## How it works

`main.ts` (Node 22, no dependencies) reads every `/input/<id>/cube.txt`
(a 54-letter facelet string, Kociemba order, faces U R F D L B) and writes
`/output/<id>/solution.txt` with a short move string in the half-turn metric.

- **Two-phase IDA\***: phase 1 reaches the G1 subgroup (oriented edges and
  corners, slice edges in the slice); phase 2 solves inside G1. Pruning tables
  (flip×slice, twist×slice, corner×slice, edge×slice) are built at startup by
  breadth-first search.
- **Three axes**: each cube is solved with the UD, FB and RL axes as the
  phase-1 axis (whole-cube rotations with colour relabelling) and the shortest
  solution is kept.
- **Deterministic**: every budget is a node count, never the wall clock, so two
  executions write the same bytes. One run answers all 10 cubes well inside the
  60-second budget (about 12 s worst case on this machine).

## Results

| set | score (of 1,000,000) | mean solution length |
| --- | --- | --- |
| practice set (kit) | 666,599 | 19.7 moves |
| 8 random 10-cube sets (80 cubes) | 694,040 mean | 19.4 moves |

House baseline (two-phase 1.0.0) on the practice set: 585,405.

## Run it locally

```sh
MAKEFUN_INPUT_DIR=path/to/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
