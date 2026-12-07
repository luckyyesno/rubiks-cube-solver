# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/luckyyesno/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/luckyyesno/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A deterministic two-phase Rubik's Cube solver in a single dependency-free
TypeScript file, built for make.fun's "Build the best Rubik's Cube solver"
bounty. It reads 54-character facelet strings (Kociemba order
`U R F D L B`) and writes back short solutions in half-turn metric
(`U`, `U2`, `U'` each count as one move).

## How it works

- **Cubie model + coordinates.** The cube is held as corner/edge
  permutation and orientation arrays. Phase 1 uses the classic Kociemba
  coordinates (twist 2187, flip 2048, slice 495); phase 2 uses corner
  permutation, UD-edge permutation (40320 each) and slice permutation (24).
- **Tables generated at startup.** All move tables and the four pruning
  tables (flip/slice, twist/slice, corner-perm/slice-perm,
  edge-perm/slice-perm) are built by BFS from the solved state when the
  program starts — no precomputed data files, so the whole submission is
  one 27 KB source file.
- **Beyond vanilla two-phase.** A plain two-phase solver returns its first
  complete solution. This solver first finds a solution, then runs an
  improvement loop: it re-searches with strictly decreasing total-length
  targets (splitting each target over phase-1 depths) under a fixed
  per-cube node budget, and keeps the shortest solution found. On random
  16–18 move scrambles this averages about **20.5 moves**, roughly
  **2.4 moves shorter** than the first-solution-only scheme.
- **Deterministic by construction.** All search budgets are node counts,
  never wall-clock time, and instances are processed in sorted path
  order — two runs on the same input produce byte-identical output.

## Running

```
node main.ts
```

The solver scans its working directory (and one level of subdirectories)
for instance files containing a facelet string (conventionally
`cube.txt`), and for each instance writes the solution next to it as
`solution.txt` (plus a `<name>.solution.txt` copy) and prints one line
per instance to stdout. Zero dependencies; runs on Node 22 with no
install step.

## Verification

An independent harness (a 3D sticker-level geometric cube model that
shares no code with the solver) generated random 16–18 move scrambles,
ran this solver as a black box, and checked the answers geometrically:

- 60/60 scrambles solved across two seeds (30 + 30), plus 24/24
  single-move and short-sequence probes.
- Average solution length 20.3–20.7 vs 23.0–23.1 for the
  first-solution-only mode (the vanilla two-phase behaviour) on the same
  scrambles; par (scramble length − 2) averages 15.0.
- A 10-instance batch (the size of one grading run) completes in about
  10 seconds, far inside the 60-second limit.
- Two runs over the same inputs produce byte-identical answers.

## License

MIT — see `LICENSE`.
