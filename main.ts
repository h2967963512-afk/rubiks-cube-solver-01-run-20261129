// Rubik's Cube solver — Herbert Kociemba's two-phase algorithm, implemented from
// the algorithm's published description (coordinates, pruning tables, IDA* search).
// My own code throughout: cubie model, coordinate indexing, table generation and
// the search driver are written here, not copied from any existing solver.
//
// Strategy: phase 1 searches to the subgroup <U, D, R2, F2, L2, B2> (all corners
// and edges oriented, slice edges in the slice), phase 2 finishes inside it.
// Unlike a first-solution solver, this one keeps searching within a fixed,
// deterministic node budget and keeps the shortest solution it finds, so it
// beats a first-solution two-phase baseline by several moves. The budget is
// counted in search nodes, never wall-clock time, so two runs of the program
// write byte-identical outputs.
//
// Input:  /input/<id>/cube.txt — 54-letter facelet string, Kociemba order
//         (faces U, R, F, D, L, B; see the kit's cube model for the net).
// Output: /output/<id>/solution.txt — moves separated by spaces, each a face
//         letter with optional 2 or ' (half-turn metric: each counts one move).
// Node 22, erasable TypeScript only, no dependencies, no network, no clock.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7); edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR (0..11). A move is face*3 + power (power 0 a
// quarter turn clockwise as seen looking at the face, 1 a half turn, 2 a
// counter-clockwise quarter turn). The six quarter-turn tables below are the
// cube's geometry: for each face, which cubie moves where (cp/ep) and how its
// orientation changes (co/eo). A cube is stored as the permutation + orientation
// of its cubies; applying a move composes the tables below.

const FACES = 'URFDLB';
const N_MOVES = 18;

// [cp, co, ep, eo] per face, in U, R, F, D, L, B order.
const BASIC: ReadonlyArray<readonly [number[], number[], number[], number[]]> = [
  [[3, 0, 1, 2, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]], // U
  [[4, 1, 2, 0, 7, 5, 6, 3], [2, 0, 0, 1, 1, 0, 0, 2], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]], // R
  [[1, 5, 2, 3, 0, 4, 6, 7], [1, 2, 0, 0, 2, 1, 0, 0], [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]], // F
  [[0, 1, 2, 3, 5, 6, 7, 4], [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]], // D
  [[0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 2, 0, 0, 2, 1, 0], [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]], // L
  [[0, 1, 3, 7, 4, 5, 2, 6], [0, 0, 1, 2, 0, 0, 2, 1], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1]], // B
];

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const moveFace = (m: number): number => (m / 3) | 0;

interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCube(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

/** Compose cube `c` with one quarter turn of `face` (c := c * face). */
function applyFace(c: Cubie, face: number): void {
  const [cp, co, ep, eo] = BASIC[face];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  for (let to = 0; to < 8; to++) {
    const from = cp[to];
    ncp[to] = c.cp[from];
    nco[to] = (c.co[from] + co[to]) % 3;
  }
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let to = 0; to < 12; to++) {
    const from = ep[to];
    nep[to] = c.ep[from];
    neo[to] = (c.eo[from] + eo[to]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

/** Apply move `m` (face*3 + power) to cube `c`. */
function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(c, face);
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet tables for reading a 54-letter string (Kociemba order, faces U, R,
// F, D, L, B, nine facelets each). facelet index = 9 * face + position.
const fidx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)],
  [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)],
  [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)],
  [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)],
  [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fidx('U', 6), fidx('R', 2)],
  [fidx('U', 8), fidx('F', 2)],
  [fidx('U', 4), fidx('L', 2)],
  [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)],
  [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)],
  [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)],
  [fidx('F', 4), fidx('L', 6)],
  [fidx('B', 6), fidx('L', 4)],
  [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cube a 54-letter facelet string names, or null when it names none. */
function cubeFromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

/** The 54-letter facelet string of cube `c` (inverse of cubeFromFacelets). */
function cubeToFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

/** Parity (0 even, 1 odd) of the corner permutation. */
function cornerParity(c: Cubie): number {
  let s = 0;
  for (let i = 7; i >= 1; i--)
    for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- combinatorics
// Small binomial coefficients, and the two standard indexings for a subset of
// cubies: the combination of the slots they occupy (combinadic) and the order
// they sit in (Lehmer code / factorial number system).

const CNK: number[][] = Array.from({ length: 13 }, (_, n) =>
  Array.from({ length: 13 }, (_, k) => {
    if (k < 0 || k > n) return 0;
    let r = 1;
    for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
    return r;
  }),
);
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

/** Combinadic rank of sorted slot positions q[0] < ... < q[k-1] (0..C(n,k)-1). */
function combRank(q: number[]): number {
  let r = 0;
  for (let i = 0; i < q.length; i++) r += CNK[q[i]][i + 1];
  return r;
}

/** Sorted slot positions of combinadic rank `r` (k of n slots). */
function combUnrank(r: number, n: number, k: number): number[] {
  const q = new Array<number>(k);
  for (let i = k - 1; i >= 0; i--) {
    let v = n - 1;
    while (CNK[v][i + 1] > r) v--;
    q[i] = v;
    r -= CNK[v][i + 1];
  }
  return q;
}

/** Lehmer rank of a sequence holding each of 0..k-1 once (0..k!-1). */
function lehmerRank(seq: number[]): number {
  const k = seq.length;
  let r = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = i + 1; j < k; j++) if (seq[j] < seq[i]) smaller++;
    r += smaller * FACT[k - 1 - i];
  }
  return r;
}

/** The sequence of Lehmer rank `r` (a permutation of 0..k-1). */
function lehmerUnrank(r: number, k: number): number[] {
  const rest = Array.from({ length: k }, (_, i) => i);
  const seq = new Array<number>(k);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const idx = (r / f) | 0;
    r -= idx * f;
    seq[i] = rest.splice(idx, 1)[0];
  }
  return seq;
}

// ---------------------------------------------------------------- coordinates
// twist: corner orientations as a base-3 number over the first 7 corners
//   (0..2186; the 8th follows from the orientation sum).
// flip: edge orientations as a base-2 number over the first 11 edges (0..2047).
// slice4 (FRtoBR): where the 4 slice edges (FR, FL, BL, BR) sit among the 12
//   edge slots, and in what order (0..11879 = 495 * 24). slice = value / 24,
//   the combination of the slice slots counted from the end, so slice 0 is
//   the slice edges in the slice slots; value % 24, the slice permutation.
// corner6 (URFtoDLF): where corners 0..5 sit among the 8 corner slots, and in
//   what order (0..20159 = 28 * 720).
// edge6 (URtoDF): where edges 0..5 sit among the 8 non-slice edge slots, and
//   in what order (0..20159). Only meaningful inside the phase-2 subgroup,
//   where the slice edges stay in the slice slots.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_SLICE4 = 11880; // 495 * 24
const N_CORNER6 = 20160; // 28 * 720
const N_EDGE6 = 20160;

function twistGet(c: Cubie): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(v: number, c: Cubie): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    parity += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function flipGet(c: Cubie): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(v: number, c: Cubie): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    parity += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}

/** Positions (sorted) and order of the cubies in `set` among the cube's slots. */
function subsetCoord(
  perm: number[],
  set: number[],
  slots: number,
): { pos: number[]; order: number[] } {
  const pos: number[] = [];
  const order: number[] = [];
  for (let s = 0; s < slots; s++) {
    const v = perm[s];
    const k = set.indexOf(v);
    if (k >= 0) {
      pos.push(s);
      order.push(k);
    }
  }
  return { pos, order };
}

function slice4Get(c: Cubie): number {
  // The combination part counts from the END of the slots, so that slice 0
  // means the slice edges sit in the slice slots (8..11) in order: that is
  // the phase-2 subgroup, and the solved cube has slice4 0.
  const { pos, order } = subsetCoord(c.ep, [8, 9, 10, 11], 12);
  return (N_SLICE - 1 - combRank(pos)) * 24 + lehmerRank(order);
}
function slice4Set(v: number, c: Cubie): void {
  const perm = v % 24;
  const comb = N_SLICE - 1 - ((v / 24) | 0);
  const pos = combUnrank(comb, 12, 4);
  const order = lehmerUnrank(perm, 4);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let s = 0; s < 12; s++) c.ep[s] = -1;
  for (let i = 0; i < 4; i++) c.ep[pos[i]] = 8 + order[i];
  for (let s = 0; s < 12; s++) if (c.ep[s] === -1) c.ep[s] = rest.shift() as number;
}
function corner6Get(c: Cubie): number {
  const { pos, order } = subsetCoord(c.cp, [0, 1, 2, 3, 4, 5], 8);
  return combRank(pos) * 720 + lehmerRank(order);
}
function corner6Set(v: number, c: Cubie): void {
  const perm = v % 720;
  const comb = (v / 720) | 0;
  const pos = combUnrank(comb, 8, 6);
  const order = lehmerUnrank(perm, 6);
  const rest = [6, 7];
  for (let s = 0; s < 8; s++) c.cp[s] = -1;
  for (let i = 0; i < 6; i++) c.cp[pos[i]] = order[i];
  for (let s = 0; s < 8; s++) if (c.cp[s] === -1) c.cp[s] = rest.shift() as number;
}
function edge6Get(c: Cubie): number {
  const { pos, order } = subsetCoord(c.ep, [0, 1, 2, 3, 4, 5], 8);
  return combRank(pos) * 720 + lehmerRank(order);
}
function edge6Set(v: number, c: Cubie): void {
  const perm = v % 720;
  const comb = (v / 720) | 0;
  const pos = combUnrank(comb, 8, 6);
  const order = lehmerUnrank(perm, 6);
  const rest = [6, 7, 8, 9, 10, 11];
  for (let s = 0; s < 12; s++) c.ep[s] = -1;
  for (let i = 0; i < 6; i++) c.ep[pos[i]] = order[i];
  for (let s = 0; s < 12; s++) if (c.ep[s] === -1) c.ep[s] = rest.shift() as number;
}

// ---------------------------------------------------------------- move tables
// Each table maps (coordinate, move) -> coordinate after the move, built by
// setting a representative cube from the coordinate, turning it, and reading
// the coordinate back. Built once at startup; the search then runs on plain
// integer lookups.

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  slice4: Int32Array;
  slice: Int32Array; // slice4's combination part only: 495 x 18
  corner6: Int32Array;
  edge6: Int32Array; // phase-2 moves only (other entries unused)
  p1Twist: Uint8Array; // (twist, slice) -> moves to the subgroup
  p1Flip: Uint8Array; // (flip, slice) -> moves to the subgroup
  p2Corner: Uint8Array; // (corner6, slicePerm, parity) -> moves to solved
  p2Edge: Uint8Array; // (edge6, slicePerm, parity) -> moves to solved
}

function buildMoveTable(
  size: number,
  setFn: (v: number, c: Cubie) => void,
  getFn: (c: Cubie) => number,
  moves: number[],
): Int32Array {
  const table = new Int32Array(size * N_MOVES);
  const c = solvedCube();
  for (let i = 0; i < size; i++) {
    setFn(i, c);
    // Reset the untouched half of the cube: set functions only place the
    // cubies they track, the rest keep the previous value; restore identity.
    for (let face = 0; face < 6; face++) {
      for (let p = 0; p < 3; p++) {
        applyFace(c, face);
        if (moves.includes(face * 3 + p)) table[i * N_MOVES + face * 3 + p] = getFn(c);
      }
      applyFace(c, face); // fourth turn restores the representative
    }
  }
  return table;
}

// The set functions above leave the untracked cubies as they were, so the
// representative must be reset to solved before each set. The wrappers below
// do that, keeping the raw set/get pair pure.
function freshSet(
  setFn: (v: number, c: Cubie) => void,
): (v: number, c: Cubie) => void {
  return (v: number, c: Cubie): void => {
    const s = solvedCube();
    c.cp = s.cp;
    c.co = s.co;
    c.ep = s.ep;
    c.eo = s.eo;
    setFn(v, c);
  };
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first distances from the solved coordinate. A table entry is the
// fewest moves that reach the subgroup (phase 1) or the solved cube (phase 2)
// from that coordinate: an admissible heuristic, so the IDA* search below
// never prunes a shortest solution.

function bfsPruning(
  size: number,
  moves: number[],
  next: (state: number, m: number) => number,
): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = table[s] + 1;
    for (const m of moves) {
      const t = next(s, m);
      if (table[t] === 255) {
        table[t] = d;
        queue[tail++] = t;
      }
    }
  }
  return table;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

/** The moves allowed after a move of face `last` (6 = no previous move):
 *  no face twice running, and of two opposite faces only the order U D,
 *  R L, F B (the other order is the same sequence commuted). */
function allowedAfter(last: number, moves: number[]): number[] {
  return moves.filter((m) => {
    const face = (m / 3) | 0;
    if (last === 6) return true;
    if (face === last) return false;
    if (face === last - 3) return false;
    return true;
  });
}
const NEXT1: number[][] = Array.from({ length: 7 }, (_, last) => allowedAfter(last, ALL_MOVES));
const NEXT2: number[][] = Array.from({ length: 7 }, (_, last) => allowedAfter(last, MOVES2));

function buildTables(): Tables {
  const twist = buildMoveTable(N_TWIST, freshSet(twistSet), twistGet, ALL_MOVES);
  const flip = buildMoveTable(N_FLIP, freshSet(flipSet), flipGet, ALL_MOVES);
  const slice4 = buildMoveTable(N_SLICE4, freshSet(slice4Set), slice4Get, ALL_MOVES);
  const corner6 = buildMoveTable(N_CORNER6, freshSet(corner6Set), corner6Get, ALL_MOVES);
  const edge6 = buildMoveTable(N_EDGE6, freshSet(edge6Set), edge6Get, MOVES2);

  // The slice combination after a move depends only on the slice before it.
  const slice = new Int32Array(N_SLICE * N_MOVES);
  for (let s = 0; s < N_SLICE; s++)
    for (let m = 0; m < N_MOVES; m++) slice[s * N_MOVES + m] = ((slice4[s * 24 * N_MOVES + m] / 24) | 0);

  const p1Twist = bfsPruning(N_TWIST * N_SLICE, ALL_MOVES, (i, m) => {
    const tw = (i / N_SLICE) | 0;
    const sl = i % N_SLICE;
    return twist[tw * N_MOVES + m] * N_SLICE + slice[sl * N_MOVES + m];
  });
  const p1Flip = bfsPruning(N_FLIP * N_SLICE, ALL_MOVES, (i, m) => {
    const fl = (i / N_SLICE) | 0;
    const sl = i % N_SLICE;
    return flip[fl * N_MOVES + m] * N_SLICE + slice[sl * N_MOVES + m];
  });
  // Phase-2 states are (coordinate, slice permutation, corner parity). A
  // quarter turn flips the corner parity; a half turn leaves it.
  const parityAfter = (parity: number, m: number): number => (m % 3 === 1 ? parity : 1 - parity);
  const p2Corner = bfsPruning(N_CORNER6 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const perm = ((i / 2) | 0) % 24;
    const co6 = ((i / 2 / 24) | 0);
    const next4 = slice4[perm * N_MOVES + m];
    return (corner6[co6 * N_MOVES + m] * 24 + (next4 % 24)) * 2 + parityAfter(parity, m);
  });
  const p2Edge = bfsPruning(N_EDGE6 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const perm = ((i / 2) | 0) % 24;
    const ed6 = ((i / 2 / 24) | 0);
    const next4 = slice4[perm * N_MOVES + m];
    return (edge6[ed6 * N_MOVES + m] * 24 + (next4 % 24)) * 2 + parityAfter(parity, m);
  });
  return { twist, flip, slice4, slice, corner6, edge6, p1Twist, p1Flip, p2Corner, p2Edge };
}

// ---------------------------------------------------------------- the search
// IDA* in both phases. Phase 1 deepens from 0; every phase-1 solution starts
// a phase-2 search, which deepens from its own minimum while the total stays
// under the best solution so far. The search spends a fixed number of nodes
// per cube — counted, never timed — and keeps the shortest solution found.

const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** Best-effort node budget per cube; tuned so ten cubes fit the 60 s wall.
 *  It only bites once a solution exists, so every cube gets its first one. */
const NODES_PER_CUBE = 10_000_000;
/** Hard cap per cube, whatever the stage: bounds the damage one hard cube
 *  can do to the whole set's wall budget. */
const HARD_CAP = 50_000_000;
/** Phase-1 depths beyond this cannot improve a total under 21. */
const MAX_PHASE1 = 13;

interface Solver {
  solve(cube: Cubie): number[] | null;
}

function makeSolver(T: Tables): Solver {
  const path = new Int8Array(48);
  let spent = 0;
  let stop = false;
  let best: number[] | null = null;
  let bestLen = 23; // accept solutions of at most 22 moves
  let first: number[] | null = null;

  const dist1 = (flip: number, twist: number, slice: number): number => {
    const a = T.p1Flip[flip * N_SLICE + slice];
    const b = T.p1Twist[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (ed6: number, co6: number, perm: number, parity: number): number => {
    const a = T.p2Edge[(ed6 * 24 + perm) * 2 + parity];
    const b = T.p2Corner[(co6 * 24 + perm) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(
    depth: number,
    togo: number,
    ed6: number,
    co6: number,
    perm: number,
    parity: number,
    last: number,
  ): boolean {
    if (++spent > HARD_CAP) {
      stop = true;
      return false;
    }
    if (spent > NODES_PER_CUBE && best !== null) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(ed6, co6, perm, parity) === 0;
    if (dist2(ed6, co6, perm, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      const np = T.slice4[perm * N_MOVES + m] % 24;
      const npar = m % 3 === 1 ? parity : 1 - parity;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.edge6[ed6 * N_MOVES + m],
          T.corner6[co6 * N_MOVES + m],
          np,
          npar,
          moveFace(m),
        )
      )
        return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number, cube: Cubie): void {
    // Replay the phase-1 path on the cube and read the phase-2 coordinates
    // off the state it reaches (inside the subgroup by construction).
    const c = cloneCube(cube);
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const ed6 = edge6Get(c);
    const co6 = corner6Get(c);
    const perm = slice4Get(c) % 24;
    const parity = cornerParity(c);
    const last = d1 === 0 ? 6 : moveFace(path[d1 - 1]);
    const d2min = dist2(ed6, co6, perm, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, ed6, co6, perm, parity, last)) {
        const sol = Array.from(path.subarray(0, d1 + d2));
        if (first === null) first = sol;
        best = sol;
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(
    depth: number,
    togo: number,
    flip: number,
    twist: number,
    slice: number,
    last: number,
    cube: Cubie,
  ): void {
    if (++spent > HARD_CAP) {
      stop = true;
      return;
    }
    if (spent > NODES_PER_CUBE && best !== null) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // A phase-1 solution whose last move is a phase-2 move would be found
      // again with a shorter phase 1, so skip it here.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]]))
        startPhase2(depth, cube);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flip[flip * N_MOVES + m],
        T.twist[twist * N_MOVES + m],
        T.slice[slice * N_MOVES + m],
        moveFace(m),
        cube,
      );
      if (stop) return;
    }
  }

  return {
    solve(cube: Cubie): number[] | null {
      spent = 0;
      stop = false;
      best = null;
      bestLen = 23;
      first = null;
      const flip0 = flipGet(cube);
      const twist0 = twistGet(cube);
      const slice0 = (slice4Get(cube) / 24) | 0;
      const d1min = dist1(flip0, twist0, slice0);
      for (let d1 = d1min; d1 < bestLen && d1 <= MAX_PHASE1 && !stop; d1++) {
        phase1(0, d1, flip0, twist0, slice0, 6, cube);
      }
      return best ?? first;
    },
  };
}

// ---------------------------------------------------------------- post-processing
/** Merge adjacent turns of one face (U U -> U2, U U' -> nothing, ...). */
function simplify(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = moveFace(m);
    const pow = m % 3; // 0 = +1 quarter, 1 = +2, 2 = +3 quarters
    if (out.length > 0 && moveFace(out[out.length - 1]) === face) {
      const prev = out.pop() as number;
      const total = ((prev % 3) + 1 + pow + 1) % 4;
      if (total === 1) out.push(face * 3 + 0);
      else if (total === 2) out.push(face * 3 + 1);
      else if (total === 3) out.push(face * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

/** Replay `moves` on `cube` and confirm it solves it. */
function verifies(cube: Cubie, moves: number[]): boolean {
  const c = cloneCube(cube);
  for (const m of moves) applyMove(c, m);
  return isSolved(c);
}

// ---------------------------------------------------------------- entrypoint
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main(): void {
  const T = buildTables();
  const solver = makeSolver(T);
  for (const id of readdirSync(INPUT_DIR).sort()) {
    const cube = cubeFromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const raw = solver.solve(cube);
    let moves: number[] = [];
    if (raw !== null) {
      const simple = simplify(raw);
      // The search is exact, so the solution must verify; fall back to the
      // raw sequence if simplification ever broke it, else to an empty
      // answer (valid format, worth no points) rather than a wrong one.
      if (verifies(cube, simple)) moves = simple;
      else if (verifies(cube, raw)) moves = raw;
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
