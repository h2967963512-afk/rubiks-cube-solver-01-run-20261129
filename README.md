# Two-Phase Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/h2967963512-afk/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/h2967963512-afk/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

An entry for make.fun's `rubiks-cube-solver-01-run-20261129` bounty ("Build the best Rubik's Cube solver, 29 November 2026").

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in a single
`main.ts` (no dependencies, no network, no clock). Phase 1 searches to the
subgroup `<U, D, R2, F2, L2, B2>` — all corners and edges oriented, slice edges
in the slice — guided by breadth-first pruning tables over the twist/flip/slice
coordinates; phase 2 finishes inside the subgroup, guided by pruning tables
over the corner/edge permutation coordinates, slice permutation and corner
parity. All tables are generated at startup from the cubie model, so the
repository stays small and the program is fully self-contained.

Unlike a first-solution two-phase solver, this one keeps searching after its
first solution and keeps the shortest one it finds, within a fixed node
budget per cube (10,000,000 nodes). The budget is counted in search nodes,
never wall-clock time, so two runs write byte-identical outputs. The budget
only bites once a solution exists, so every cube gets its first solution, and
a hard cap of 50,000,000 nodes bounds what one hard cube can cost the set's
60-second wall. Solutions are simplified (adjacent turns of one face merged)
and verified by replaying them on the cube before they are written; a cube
whose solution ever failed verification would get an empty answer instead of
a wrong one.

## Practice score

**653,831 / 1,000,000** on the kit's practice set (house baseline two-phase
1.0.0: 564,967 on the same set). Solution lengths 16, 21, 20, 21, 19, 20, 20,
19, 20, 21 — mean 19.7 moves. Wall time ~5.4 s for the set of 10 on this
machine (limit 60 s). On 60 further random scrambles drawn with the
competition generator's rules (16–18 moves, no cancelling neighbours), all 60
solved, mean length ~20.0, set scores 635,137–695,016.

## Run it

```sh
node main.ts  # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

Locally: `MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts`

## Layout

- `main.ts` — the whole solver: cubie model, coordinates, move/pruning tables,
  two-phase IDA* search, I/O.
- `.makefun/owner.json` — claim file naming the account's wallet.
- `LICENSE` — MIT.

## License

MIT — see `LICENSE`.
