// Rubik's Cube solver for the make.fun bounty
// "Build the best Rubik's Cube solver" (rubiks-cube-solver-01-run-20261206).
//
// One program answers a set of scrambled 3x3x3 cubes. Each instance is a
// 54-letter facelet string in Kociemba's order (faces U, R, F, D, L, B).
// The answer for each cube is a move string in the half-turn metric
// (U, U2, U' each count one move), as short as we can make it.
//
// Method: Kociemba two-phase search, strengthened in the ways that matter
// against a plain "two-phase 1.0" house baseline:
//   * the first solution is only a starting point — an improvement loop then
//     re-searches with strictly decreasing total-length targets, down towards
//     the heuristic lower bound, so the returned solution is the shortest one
//     found, not the first one found;
//   * the work budget is counted in search nodes, never in wall-clock time,
//     so two executions of the same input write exactly the same bytes
//     (the bounty requires deterministic output);
//   * all pruning/move tables are generated at start-up from the base move
//     definitions — the repository ships no precomputed data files.
//
// No dependencies. Node's standard library only (fs / path for instance I/O).

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Cubie cube model (Kociemba's conventions).
// Corners: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edges:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//          8 FR, 9 FL, 10 BL, 11 BR.
// Moves are indexed face * 3 + kind, faces U=0 R=1 F=2 D=3 L=4 B=5,
// kind 0 = clockwise quarter, 1 = half, 2 = counter-clockwise quarter.
// ---------------------------------------------------------------------------

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// The six basic quarter turns, as cubie states reached from solved
// (Herbert Kociemba's published move tables).
const BASE_MOVES: Cubie[] = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// out = a followed by b, i.e. the state reached by applying move/state b
// first and then a — Kociemba's multiply. applyMove(s, m) = multiply(s, m)
// applies m to the state s.
function multiply(a: Cubie, b: Cubie): Cubie {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

function multiplyInPlace(target: Cubie, a: Cubie, b: Cubie): void {
  const tcp = target.cp, tco = target.co, tep = target.ep, teo = target.eo;
  for (let i = 0; i < 8; i++) {
    tcp[i] = a.cp[b.cp[i]];
    tco[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    tep[i] = a.ep[b.ep[i]];
    teo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
}

// All 18 moves and their inverses, as cubie states.
const MOVE_CUBIES: Cubie[] = [];
const INV_MOVE_CUBIES: Cubie[] = [];
for (let f = 0; f < 6; f++) {
  const q = BASE_MOVES[f];
  const h = multiply(q, q);
  const c = multiply(h, q);
  MOVE_CUBIES.push(q, h, c);
}
for (let m = 0; m < 18; m++) {
  const f = (m / 3) | 0;
  const inv = f * 3 + (2 - (m % 3));
  INV_MOVE_CUBIES.push(MOVE_CUBIES[inv]);
}

// ---------------------------------------------------------------------------
// Coordinates.
// ---------------------------------------------------------------------------

function getTwist(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function setTwist(c: Cubie, t: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = t % 3;
    sum += c.co[i];
    t = (t / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}
function getFlip(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function setFlip(c: Cubie, f: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = f % 2;
    sum += c.eo[i];
    f = (f / 2) | 0;
  }
  c.eo[11] = (2 - (sum % 2)) % 2;
}

const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array<number>(13).fill(0));
  BINOM[n][0] = 1;
  for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
function binom(n: number, k: number): number {
  if (k < 0 || k > n || n < 0) return 0;
  return BINOM[n][k];
}

// Slice coordinate: colex rank of the set of positions holding the four
// slice edges (FR, FL, BL, BR = edge ids 8..11). Solved cube -> 494.
function getSlice(c: Cubie): number {
  let rank = 0;
  let j = 0;
  for (let i = 0; i < 12; i++) {
    if (c.ep[i] >= 8) {
      j++;
      rank += binom(i, j);
    }
  }
  return rank;
}
const SLICE_SOLVED = 494;
function setSlice(c: Cubie, rank: number): void {
  // Choose positions for slice edges by colex unranking, then place the
  // slice edges there in order and the UD edges in the remaining slots.
  const isSlicePos = new Array<boolean>(12).fill(false);
  let r = rank;
  let k = 4;
  for (let p = 11; p >= 0 && k > 0; p--) {
    if (binom(p, k) <= r) {
      isSlicePos[p] = true;
      r -= binom(p, k);
      k--;
    }
  }
  let s = 8, u = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = isSlicePos[i] ? s++ : u++;
}

// Factorial (Lehmer) rank of a permutation of 0..n-1 held in arr[0..n-1].
function permRank(arr: number[], n: number): number {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) smaller++;
    rank = rank * (n - i) + smaller;
  }
  return rank;
}
function permUnrank(arr: number[], n: number, rank: number): void {
  const used = new Array<boolean>(n).fill(false);
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let idx = (r / f) | 0;
    r = r % f;
    let v = -1;
    for (let j = 0; j < n; j++) {
      if (!used[j]) {
        if (idx === 0) { v = j; break; }
        idx--;
      }
    }
    arr[i] = v;
    used[v] = true;
  }
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function getCornerPerm(c: Cubie): number { return permRank(c.cp, 8); }
function setCornerPerm(c: Cubie, rank: number): void { permUnrank(c.cp, 8, rank); }
// Permutation rank of the eight UD edges in slots 0..7 (phase-2 coordinate).
function getUDEdgePerm(c: Cubie): number { return permRank(c.ep, 8); }
function setUDEdgePerm(c: Cubie, rank: number): void {
  permUnrank(c.ep, 8, rank);
  c.ep[8] = 8; c.ep[9] = 9; c.ep[10] = 10; c.ep[11] = 11;
}
// Permutation rank of the four slice edges inside slots 8..11.
function getSlicePerm(c: Cubie): number {
  const s = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8];
  return permRank(s, 4);
}
function setSlicePerm(c: Cubie, rank: number): void {
  const s = [0, 0, 0, 0];
  permUnrank(s, 4, rank);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = s[i] + 8;
}

// ---------------------------------------------------------------------------
// Move tables for the coordinates, generated from the base moves.
// ---------------------------------------------------------------------------

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495;
const N_CPERM = 40320, N_EPERM = 40320, N_SPERM = 24;

let twistMove: Int32Array;
let flipMove: Int32Array;
let sliceMove: Int32Array;
// Phase-2 moves: U, U2, U', D, D2, D', R2, F2, L2, B2 (indices into MOVES18).
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
let cPermMove: Int32Array; // [40320][10]
let ePermMove: Int32Array; // [40320][10]
let sPermMove: Int32Array; // [24][10]

function buildMoveTables(): void {
  const tmp = solvedCubie();
  twistMove = new Int32Array(N_TWIST * 18);
  for (let v = 0; v < N_TWIST; v++) {
    const c = solvedCubie(); setTwist(c, v);
    for (let m = 0; m < 18; m++) {
      multiplyInPlace(tmp, c, MOVE_CUBIES[m]);
      twistMove[v * 18 + m] = getTwist(tmp);
    }
  }
  flipMove = new Int32Array(N_FLIP * 18);
  for (let v = 0; v < N_FLIP; v++) {
    const c = solvedCubie(); setFlip(c, v);
    for (let m = 0; m < 18; m++) {
      multiplyInPlace(tmp, c, MOVE_CUBIES[m]);
      flipMove[v * 18 + m] = getFlip(tmp);
    }
  }
  sliceMove = new Int32Array(N_SLICE * 18);
  for (let v = 0; v < N_SLICE; v++) {
    const c = solvedCubie(); setSlice(c, v);
    for (let m = 0; m < 18; m++) {
      multiplyInPlace(tmp, c, MOVE_CUBIES[m]);
      sliceMove[v * 18 + m] = getSlice(tmp);
    }
  }
  cPermMove = new Int32Array(N_CPERM * 10);
  for (let v = 0; v < N_CPERM; v++) {
    const c = solvedCubie(); setCornerPerm(c, v);
    for (let k = 0; k < 10; k++) {
      multiplyInPlace(tmp, c, MOVE_CUBIES[PHASE2_MOVES[k]]);
      cPermMove[v * 10 + k] = getCornerPerm(tmp);
    }
  }
  ePermMove = new Int32Array(N_EPERM * 10);
  for (let v = 0; v < N_EPERM; v++) {
    const c = solvedCubie(); setUDEdgePerm(c, v);
    for (let k = 0; k < 10; k++) {
      multiplyInPlace(tmp, c, MOVE_CUBIES[PHASE2_MOVES[k]]);
      ePermMove[v * 10 + k] = getUDEdgePerm(tmp);
    }
  }
  sPermMove = new Int32Array(N_SPERM * 10);
  for (let v = 0; v < N_SPERM; v++) {
    const c = solvedCubie(); setSlicePerm(c, v);
    for (let k = 0; k < 10; k++) {
      multiplyInPlace(tmp, c, MOVE_CUBIES[PHASE2_MOVES[k]]);
      sPermMove[v * 10 + k] = getSlicePerm(tmp);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables (breadth-first from the solved coordinate pair).
// Phase 1: (slice, flip) and (slice, twist).
// Phase 2: (slicePerm, cornerPerm) and (slicePerm, UDEdgePerm).
// ---------------------------------------------------------------------------

let prunFlipSlice: Uint8Array;  // index slice * 2048 + flip
let prunTwistSlice: Uint8Array; // index slice * 2187 + twist
let prunCPermSPerm: Uint8Array; // index slicePerm * 40320 + cornerPerm
let prunEPermSPerm: Uint8Array; // index slicePerm * 40320 + edgePerm

function bfsPrune(size: number, start: number, expand: (state: number, out: number[]) => void, nMoves: number): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  const out: number[] = new Array<number>(nMoves);
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    expand(cur, out);
    for (let k = 0; k < nMoves; k++) {
      const ns = out[k];
      if (dist[ns] === 255) {
        dist[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

function buildPruningTables(): void {
  prunFlipSlice = bfsPrune(N_SLICE * N_FLIP, SLICE_SOLVED * N_FLIP + 0, (state, out) => {
    const slice = (state / N_FLIP) | 0;
    const flip = state % N_FLIP;
    for (let m = 0; m < 18; m++) {
      out[m] = sliceMove[slice * 18 + m] * N_FLIP + flipMove[flip * 18 + m];
    }
  }, 18);
  prunTwistSlice = bfsPrune(N_SLICE * N_TWIST, SLICE_SOLVED * N_TWIST + 0, (state, out) => {
    const slice = (state / N_TWIST) | 0;
    const twist = state % N_TWIST;
    for (let m = 0; m < 18; m++) {
      out[m] = sliceMove[slice * 18 + m] * N_TWIST + twistMove[twist * 18 + m];
    }
  }, 18);
  prunCPermSPerm = bfsPrune(N_SPERM * N_CPERM, 0, (state, out) => {
    const sp = (state / N_CPERM) | 0;
    const cp = state % N_CPERM;
    for (let k = 0; k < 10; k++) {
      out[k] = sPermMove[sp * 10 + k] * N_CPERM + cPermMove[cp * 10 + k];
    }
  }, 10);
  prunEPermSPerm = bfsPrune(N_SPERM * N_EPERM, 0, (state, out) => {
    const sp = (state / N_EPERM) | 0;
    const ep = state % N_EPERM;
    for (let k = 0; k < 10; k++) {
      out[k] = sPermMove[sp * 10 + k] * N_EPERM + ePermMove[ep * 10 + k];
    }
  }, 10);
}

function phase1Heuristic(flip: number, twist: number, slice: number): number {
  const a = prunFlipSlice[slice * N_FLIP + flip];
  const b = prunTwistSlice[slice * N_TWIST + twist];
  return a > b ? a : b;
}
function phase2Heuristic(cPerm: number, ePerm: number, sPerm: number): number {
  const a = prunCPermSPerm[sPerm * N_CPERM + cPerm];
  const b = prunEPermSPerm[sPerm * N_EPERM + ePerm];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie (Kociemba's facelet layout).
// Facelet indices: U 0..8, R 9..17, F 18..26, D 27..35, L 36..44, B 45..53.
// ---------------------------------------------------------------------------

const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOR: string[][] = [
  ["U", "R", "F"], ["U", "F", "L"], ["U", "L", "B"], ["U", "B", "R"],
  ["D", "F", "R"], ["D", "L", "F"], ["D", "B", "L"], ["D", "R", "B"],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOR: string[][] = [
  ["U", "R"], ["U", "F"], ["U", "L"], ["U", "B"], ["D", "R"], ["D", "F"],
  ["D", "L"], ["D", "B"], ["F", "R"], ["F", "L"], ["B", "L"], ["B", "R"],
];

function faceletToCubie(s: string): Cubie {
  const c = solvedCubie();
  for (let i = 0; i < 8; i++) {
    // Find the slot j holding this corner's U/D-coloured sticker.
    let ori = 0;
    for (let j = 0; j < 3; j++) {
      const col = s[CORNER_FACELET[i][j]];
      if (col === "U" || col === "D") { ori = j; break; }
    }
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    for (let j = 0; j < 8; j++) {
      if (CORNER_COLOR[j][0] === c0 && CORNER_COLOR[j][1] === c1 && CORNER_COLOR[j][2] === c2) {
        c.cp[i] = j;
        break;
      }
    }
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j][0] === a && EDGE_COLOR[j][1] === b) {
        c.ep[i] = j; c.eo[i] = 0; break;
      }
      if (EDGE_COLOR[j][0] === b && EDGE_COLOR[j][1] === a) {
        c.ep[i] = j; c.eo[i] = 1; break;
      }
    }
  }
  return c;
}

// ---------------------------------------------------------------------------
// Search. All budgets are node counts, never wall-clock, so output bytes are
// identical across executions of the same input.
// ---------------------------------------------------------------------------

let nodeBudget = 0;   // remaining nodes for the current search
let nodeStop = false; // set when the budget runs out mid-search

const FACE_OF = (m: number) => (m / 3) | 0;
const AXIS_OF = (f: number) => f % 3; // U/D -> 0, R/L -> 1, F/B -> 2

// Phase-2 DFS over the 10 phase-2 moves with an IDA*-style limit: succeeds
// as soon as the goal coordinates are reached, using at most `depthLeft`
// moves. Returns the number of tail moves written into sol (from index 0),
// or -1 on failure.
function phase2DFS(
  cPerm: number, ePerm: number, sPerm: number,
  depthLeft: number, prevFace: number, sol: number[], pos: number,
): number {
  if (cPerm === 0 && ePerm === 0 && sPerm === 0) return pos;
  if (depthLeft === 0) return -1;
  if (nodeBudget <= 0) { nodeStop = true; return -1; }
  nodeBudget--;
  if (phase2Heuristic(cPerm, ePerm, sPerm) > depthLeft) return -1;
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const f = FACE_OF(m);
    if (f === prevFace) continue;
    if (prevFace >= 0 && AXIS_OF(f) === AXIS_OF(prevFace) && f < prevFace) continue;
    sol[pos] = m;
    const r = phase2DFS(
      cPermMove[cPerm * 10 + k], ePermMove[ePerm * 10 + k], sPermMove[sPerm * 10 + k],
      depthLeft - 1, f, sol, pos + 1,
    );
    if (r >= 0) return r;
    if (nodeStop) return -1;
  }
  return -1;
}

// Phase-1 DFS to exactly `depth` moves. When it reaches a phase-1 goal
// state (flip = twist = 0, slice = SLICE_SOLVED) it tries to complete the
// cube in phase 2 with at most `maxTail` further moves, trying the shortest
// phase-2 limits first. onSolution(fullMoves) returning true stops the
// search entirely.
function phase1DFS(
  stack: Cubie[], flip: number, twist: number, slice: number,
  depth: number, maxTail: number, tailSlack: number, prevFace: number,
  path: number[],
  onSolution: (moves: number[]) => boolean,
): boolean {
  if (nodeBudget <= 0) { nodeStop = true; return false; }
  nodeBudget--;
  const cubie = stack[path.length];
  if (depth === 0) {
    if (flip === 0 && twist === 0 && slice === SLICE_SOLVED) {
      const cPerm = getCornerPerm(cubie);
      const ePerm = getUDEdgePerm(cubie);
      const sPerm = getSlicePerm(cubie);
      const h2 = phase2Heuristic(cPerm, ePerm, sPerm);
      // Phase 2 may start with any face, including the one phase 1 ended
      // on: restricting that first move can make a reachable completion
      // unreachable and the limit loop below would thrash. The combined
      // string still solves the cube, and the improvement loop compares
      // honest lengths.
      const sol2 = new Array<number>(Math.max(maxTail, 0));
      const cap = Math.min(maxTail, h2 + tailSlack);
      // Try the exact bound first, then step by 2: proving a limit
      // infeasible costs a full exhausted tree, so we halve the number
      // of proofs at the price of overshooting the tail by at most 1.
      for (let limit = h2; limit <= cap; limit += limit === h2 ? 1 : 2) {
        const used = phase2DFS(cPerm, ePerm, sPerm, limit, -1, sol2, 0);
        if (used >= 0) {
          return onSolution(path.concat(sol2.slice(0, used)));
        }
        if (nodeStop) return false;
      }
    }
    return false;
  }
  if (phase1Heuristic(flip, twist, slice) > depth) return false;
  for (let m = 0; m < 18; m++) {
    const f = FACE_OF(m);
    if (f === prevFace) continue;
    if (prevFace >= 0 && AXIS_OF(f) === AXIS_OF(prevFace) && f < prevFace) continue;
    // NB: multiplyInPlace target must not alias the source cubie.
    multiplyInPlace(stack[path.length + 1], cubie, MOVE_CUBIES[m]);
    path.push(m);
    const done = phase1DFS(
      stack,
      flipMove[flip * 18 + m], twistMove[twist * 18 + m], sliceMove[slice * 18 + m],
      depth - 1, maxTail, tailSlack, f, path, onSolution,
    );
    path.pop();
    if (done || nodeStop) return done;
  }
  return false;
}

// A stack of scratch cubies, one per search depth (phase 1 + margin).
function makeStack(start: Cubie): Cubie[] {
  const stack: Cubie[] = [cloneCubie(start)];
  for (let i = 0; i < 40; i++) stack.push(solvedCubie());
  return stack;
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Find a first solution with the classic two-phase scheme: try a range
// of phase-1 splits (each with a hard node cap, so a split whose goal
// states all complete badly cannot stall the run), complete each in
// phase 2, and keep the shortest total. Deterministic; the starting
// point for the improvement loop.
function firstSolution(start: Cubie): number[] {
  const flip0 = getFlip(start), twist0 = getTwist(start), slice0 = getSlice(start);
  const lb1 = phase1Heuristic(flip0, twist0, slice0);
  let best: number[] | null = null;
  for (let a = lb1; a <= lb1 + 10; a++) {
    let found: number[] | null = null;
    nodeBudget = 1_500_000;
    nodeStop = false;
    phase1DFS(makeStack(start), flip0, twist0, slice0, a, 24, 8, -1, [], (moves) => {
      found = moves;
      return true;
    });
    if (found && (!best || found.length < best.length)) best = found;
    if (best && a >= lb1 + 3) break; // a few splits past the first success
  }
  if (best) return best;
  // Defensive fallback (not expected): lengthening splits with a finite
  // node cap each. If even this finds nothing, return an empty move string:
  // it is in the stated format (worth 0 points but answered), while a hang
  // or crash would leave the whole set unanswered.
  for (let a = lb1 + 11; a <= lb1 + 18; a++) {
    let found: number[] | null = null;
    nodeBudget = 3_000_000;
    nodeStop = false;
    phase1DFS(makeStack(start), flip0, twist0, slice0, a, 24, 8, -1, [], (moves) => {
      found = moves;
      return true;
    });
    if (found) return found;
  }
  return [];
}

// Try to find a solution of total length <= target under a node budget.
// Returns the solution (whose length may be < target) or null.
function searchTarget(start: Cubie, target: number, budget: number): number[] | null {
  const flip0 = getFlip(start), twist0 = getTwist(start), slice0 = getSlice(start);
  const lb1 = phase1Heuristic(flip0, twist0, slice0);
  nodeBudget = budget;
  nodeStop = false;
  let result: number[] | null = null;
  for (let a = lb1; a <= target; a++) {
    const done = phase1DFS(makeStack(start), flip0, twist0, slice0, a, target - a, 4, -1, [], (moves) => {
      result = moves;
      return true;
    });
    if (done && result) return result;
    if (nodeStop) return null;
  }
  return null;
}

// Solve one cube: first solution, then improve towards the lower bound.
// The node budget is shared across targets, but each target attempt gets
// a capped slice so one infeasible target cannot starve the rest.
function solveCube(start: Cubie, totalBudget: number): number[] {
  let best = firstSolution(start);
  let remaining = totalBudget;
  const lbTotal = phase1Heuristic(getFlip(start), getTwist(start), getSlice(start));
  for (let target = best.length - 1; target >= lbTotal; target--) {
    if (remaining <= 0) break;
    const attemptsLeft = target - lbTotal + 1;
    const slice = Math.max(60_000, Math.floor(remaining / attemptsLeft));
    const sol = searchTarget(start, target, slice);
    remaining -= slice - Math.max(nodeBudget, 0);
    if (sol && sol.length < best.length) {
      best = sol;
      target = sol.length; // loop step continues at sol.length - 1
    }
  }
  return best;
}

const FACE_LETTER = ["U", "R", "F", "D", "L", "B"];
function movesToString(moves: number[]): string {
  return moves
    .map((m) => {
      const f = FACE_LETTER[FACE_OF(m)];
      const kind = m % 3;
      return kind === 0 ? f : kind === 1 ? f + "2" : f + "'";
    })
    .join(" ");
}

// ---------------------------------------------------------------------------
// The main run, following the kit's runner contract exactly (same shape as
// the kit's starter): node /bot/main.ts runs once for the whole set
// (10 cubes, one 60-second wall across all of them). Instances live under
// /input/<id>/cube.txt; the answer for each goes to
// /output/<id>/solution.txt, creating the directory. The MAKEFUN_INPUT_DIR /
// MAKEFUN_OUTPUT_DIR environment overrides exist only so the same program
// can be run locally against the kit's practice set, exactly as the kit's
// starter does; the graded run uses the defaults. Output depends only on
// the inputs and fixed node budgets — never on the clock.
// ---------------------------------------------------------------------------

const PER_CUBE_NODE_BUDGET = 20_000_000;

function extractFacelets(text: string): string | null {
  const letters = text.replace(/[^URFDLB]/g, "");
  return letters.length === 54 ? letters : null;
}

function main(): void {
  buildMoveTables();
  buildPruningTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  for (const id of readdirSync(I).sort()) {
    const facelets = extractFacelets(readFileSync(join(I, id, "cube.txt"), "utf8"));
    if (!facelets) continue;
    const cubie = faceletToCubie(facelets);
    const moves = solveCube(cubie, PER_CUBE_NODE_BUDGET);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, "solution.txt"), movesToString(moves) + "\n");
  }
}

main();
