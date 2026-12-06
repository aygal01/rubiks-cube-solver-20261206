// main.ts — a Kociemba two-phase 3x3x3 solver, written from scratch for make.fun's
// "Build the best Rubik's Cube solver" bounty (rubiks-cube-solver-01-run-20261206).
//
// One run reads every /input/<id>/cube.txt (a 54-letter facelet string, Kociemba order,
// faces U R F D L B) and writes /output/<id>/solution.txt with a short move string in
// the half-turn metric. The search is a deterministic IDA* two-phase search: phase 1
// reaches the G1 subgroup (oriented edges and corners, slice edges in the slice),
// phase 2 solves inside G1. All budgets are node counts, never the wall clock, so two
// executions write the same bytes. Pruning tables are built at startup by BFS.
//
// Usage (local): MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Moves. A move index m = face * 3 + power, faces in U R F D L B order, power 0 a
// clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.
// A cubie move table is read as: after the move, the cubie at position i is the one
// that was at position cp[i], turned by co[i] (corners, mod 3) / eo[i] (edges, mod 2).
// Corners: URF UFL ULB UBR DFR DLF DBL DRB. Edges: UR UF UL UB DR DF DL DB FR FL BL BR.
const FACES = 'URFDLB';
const MOVE_NAMES: string[] = [];
for (let f = 0; f < 6; f++) for (const p of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + p);

type CubieMove = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

const QT: CubieMove[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

/** The table for "do a, then do b". */
function composeMove(a: CubieMove, b: CubieMove): CubieMove {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

/** The 18 face turns: MOVES18[face * 3 + power]. */
const MOVES18: CubieMove[] = [];
for (let f = 0; f < 6; f++) {
  let m = QT[f];
  MOVES18.push(m);
  m = composeMove(m, QT[f]);
  MOVES18.push(m);
  m = composeMove(m, QT[f]);
  MOVES18.push(m);
}

/** INV_EP[m][p] = the position q whose edge moves to p under move m. */
const INV_EP: number[][] = MOVES18.map((mv) => {
  const inv = new Array(12);
  for (let q = 0; q < 12; q++) inv[mv.ep[q]] = q;
  return inv;
});

/** Opposite face of each face: U<->D, R<->L, F<->B. */
const OPP = [3, 4, 5, 0, 1, 2];

/** The 10 moves that stay inside G1: U U2 U' D D2 D' R2 L2 F2 B2. */
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Small combinatorics helpers.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 39916800, 479001600];
const NCR: number[][] = [];
for (let n = 0; n <= 12; n++) {
  NCR.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) NCR[n][k] = (k === 0 || k === n) ? 1 : NCR[n - 1][k - 1] + NCR[n - 1][k];
}

/** Factorial number system code of a permutation p[off .. off + n). */
function permToCode(p: ArrayLike<number>, n: number, off = 0): number {
  let code = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[off + j] < p[off + i]) c++;
    code += c * FACT[n - 1 - i];
  }
  return code;
}

/** Inverse of permToCode. */
function codeToPerm(code: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (code / f) | 0;
    code -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: corner twist (3^7 = 2187), edge flip (2^11 = 2048) and the
// slice coordinate (C(12,4) = 495): where the four slice edges FR FL BL BR sit.
// The slice rank is taken over reversed positions, so the solved cube ranks 0.
// Phase 2: corner permutation (8! = 40320), the permutation of the eight UD edges
// (8!), and the permutation of the four slice edges (4! = 24).
const TWIST_N = 2187, FLIP_N = 2048, SLICE_N = 495, PERM8_N = 40320, SPERM_N = 24;

/** Slice rank of four sorted edge positions. Solved (8,9,10,11) ranks 0. */
function sliceFromPositions(p: number[]): number {
  const r0 = 11 - p[3], r1 = 11 - p[2], r2 = 11 - p[1], r3 = 11 - p[0];
  return NCR[r0][1] + NCR[r1][2] + NCR[r2][3] + NCR[r3][4];
}

/** Inverse of sliceFromPositions. */
function positionsFromSlice(s: number): number[] {
  let r3 = 3; while (NCR[r3 + 1][4] <= s) r3++;
  s -= NCR[r3][4];
  let r2 = 2; while (NCR[r2 + 1][3] <= s) r2++;
  s -= NCR[r2][3];
  let r1 = 1; while (NCR[r1 + 1][2] <= s) r1++;
  s -= NCR[r1][2];
  let r0 = 0; while (NCR[r0 + 1][1] <= s) r0++;
  return [11 - r3, 11 - r2, 11 - r1, 11 - r0];
}

// Coordinate move tables: coordMove[coord * nMoves + move] = next coord.
const twistMove = new Uint16Array(TWIST_N * 18);
const flipMove = new Uint16Array(FLIP_N * 18);
const sliceMove = new Uint16Array(SLICE_N * 18);
const cpMove18 = new Uint16Array(PERM8_N * 18);
const cpMove10 = new Uint16Array(PERM8_N * 10);
const epMove10 = new Uint16Array(PERM8_N * 10);
const spMove10 = new Uint8Array(SPERM_N * 10);

function buildCoordMoves(): void {
  const co = new Array(8), nco = new Array(8);
  for (let t = 0; t < TWIST_N; t++) {
    let x = t, s = 0;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; s += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (s % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const M = MOVES18[m];
      for (let i = 0; i < 8; i++) nco[i] = (co[M.cp[i]] + M.co[i]) % 3;
      let code = 0;
      for (let i = 6; i >= 0; i--) code = code * 3 + nco[i];
      twistMove[t * 18 + m] = code;
    }
  }
  const eo = new Array(12), neo = new Array(12);
  for (let f = 0; f < FLIP_N; f++) {
    let x = f, s = 0;
    for (let i = 0; i < 11; i++) { eo[i] = x & 1; s += eo[i]; x >>= 1; }
    eo[11] = s & 1;
    for (let m = 0; m < 18; m++) {
      const M = MOVES18[m];
      for (let i = 0; i < 12; i++) neo[i] = (eo[M.ep[i]] + M.eo[i]) & 1;
      let code = 0;
      for (let i = 10; i >= 0; i--) code = (code << 1) | neo[i];
      flipMove[f * 18 + m] = code;
    }
  }
  for (let s = 0; s < SLICE_N; s++) {
    const pos = positionsFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const inv = INV_EP[m];
      const np = [inv[pos[0]], inv[pos[1]], inv[pos[2]], inv[pos[3]]].sort((a, b) => a - b);
      sliceMove[s * 18 + m] = sliceFromPositions(np);
    }
  }
  for (let c = 0; c < PERM8_N; c++) {
    const p = codeToPerm(c, 8);
    for (let m = 0; m < 18; m++) {
      const M = MOVES18[m];
      const np = new Array(8);
      for (let i = 0; i < 8; i++) np[i] = p[M.cp[i]];
      cpMove18[c * 18 + m] = permToCode(np, 8);
    }
  }
  for (let c = 0; c < PERM8_N; c++) {
    for (let mi = 0; mi < 10; mi++) cpMove10[c * 10 + mi] = cpMove18[c * 18 + P2[mi]];
  }
  for (let mi = 0; mi < 10; mi++) {
    const M = MOVES18[P2[mi]];
    for (let e = 0; e < PERM8_N; e++) {
      const p = codeToPerm(e, 8);
      const np = new Array(8);
      for (let i = 0; i < 8; i++) np[i] = p[M.ep[i]];
      epMove10[e * 10 + mi] = permToCode(np, 8);
    }
  }
  for (let s = 0; s < SPERM_N; s++) {
    const p = codeToPerm(s, 4);
    for (let mi = 0; mi < 10; mi++) {
      const M = MOVES18[P2[mi]];
      const np = new Array(4);
      for (let i = 0; i < 4; i++) np[i] = p[M.ep[8 + i] - 8];
      spMove10[s * 10 + mi] = permToCode(np, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables, built by breadth-first search from the solved state. A table
// value is a lower bound on the moves still needed: phase 1 uses
// max(flipSlice, twistSlice), phase 2 uses max(cornerSlice, edgeSlice).
function buildPrune(nStates: number, nMoves: number, trans: (s: number, m: number) => number): Uint8Array {
  const dist = new Uint8Array(nStates);
  dist.fill(255);
  const q = new Int32Array(nStates);
  let head = 0, tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const s2 = trans(s, m);
      if (dist[s2] === 255) { dist[s2] = d; q[tail++] = s2; }
    }
  }
  return dist;
}

let flipSlice: Uint8Array;
let twistSlice: Uint8Array;
let cornerSlice: Uint8Array;
let edgeSlice: Uint8Array;

function buildPruningTables(): void {
  flipSlice = buildPrune(FLIP_N * SLICE_N, 18, (s, m) => {
    const f = (s / SLICE_N) | 0, sl = s - f * SLICE_N;
    return flipMove[f * 18 + m] * SLICE_N + sliceMove[sl * 18 + m];
  });
  twistSlice = buildPrune(TWIST_N * SLICE_N, 18, (s, m) => {
    const t = (s / SLICE_N) | 0, sl = s - t * SLICE_N;
    return twistMove[t * 18 + m] * SLICE_N + sliceMove[sl * 18 + m];
  });
  cornerSlice = buildPrune(PERM8_N * SPERM_N, 10, (s, m) => {
    const c = (s / SPERM_N) | 0, sp = s - c * SPERM_N;
    return cpMove10[c * 10 + m] * SPERM_N + spMove10[sp * 10 + m];
  });
  edgeSlice = buildPrune(PERM8_N * SPERM_N, 10, (s, m) => {
    const e = (s / SPERM_N) | 0, sp = s - e * SPERM_N;
    return epMove10[e * 10 + m] * SPERM_N + spMove10[sp * 10 + m];
  });
}

// ---------------------------------------------------------------------------
// Search. Node budgets are fixed counts, so the search is fully deterministic.
// The edge permutation is not tracked through the phase-1 search: at a G1 leaf it
// is rebuilt by replaying the phase-1 path over the start cube's edges (leaves in
// G1 are rare, so this is far cheaper than permuting edges at every node).
let startEp: number[] = [];

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let found: number[] | null = null;

/** Phase 2: solve inside G1 from (cp, ep, sp) within maxDepth moves. */
function phase2(cp: number, ep: number, sp: number, depth: number, maxDepth: number, lastFace: number, path: number[]): boolean {
  if (aborted) return false;
  if (++nodes > nodeLimit) { aborted = true; return false; }
  const a = cornerSlice[cp * SPERM_N + sp];
  const b = edgeSlice[ep * SPERM_N + sp];
  const h = a > b ? a : b;
  if (h > maxDepth - depth) return false;
  if (h === 0) return true;
  for (let mi = 0; mi < 10; mi++) {
    const m = P2[mi];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && OPP[face] === lastFace && face < lastFace) continue;
    path.push(m);
    if (phase2(cpMove10[cp * 10 + mi], epMove10[ep * 10 + mi], spMove10[sp * 10 + mi], depth + 1, maxDepth, face, path)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

/**
 * Phase 1: reach G1 in exactly d1 moves, then solve phase 2 within total - d1.
 * The edge permutation at this depth lives in EP_BUFS[depth]; the call writes the
 * child's edges into EP_BUFS[depth + 1] before recursing.
 */
function phase1(flip: number, twist: number, slice: number, cp: number, depth: number, d1: number, total: number, lastFace: number, path: number[]): boolean {
  if (aborted) return false;
  if (++nodes > nodeLimit) { aborted = true; return false; }
  const a = flipSlice[flip * SLICE_N + slice];
  const b = twistSlice[twist * SLICE_N + slice];
  if ((a > b ? a : b) > d1 - depth) return false;
  if (depth === d1) {
    if (flip === 0 && twist === 0 && slice === 0) {
      let ep = startEp.slice();
      for (const pm of path) {
        const PM = MOVES18[pm];
        const ne = new Array(12);
        for (let i = 0; i < 12; i++) ne[i] = ep[PM.ep[i]];
        ep = ne;
      }
      const ep8 = permToCode(ep, 8, 0);
      const sp = permToCode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4, 0);
      const p2: number[] = [];
      if (phase2(cp, ep8, sp, 0, total - d1, lastFace, p2)) {
        found = path.concat(p2);
        return true;
      }
    }
    return false;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && OPP[face] === lastFace && face < lastFace) continue;
    path.push(m);
    if (phase1(flipMove[flip * 18 + m], twistMove[twist * 18 + m], sliceMove[slice * 18 + m], cpMove18[cp * 18 + m], depth + 1, d1, total, face, path)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

// Total lengths tried, shortest first, with the node budget for each attempt.
const TOTALS = [18, 19, 20, 21, 22, 23, 24];
const BUDGETS = [1_000_000, 3_000_000, 8_000_000, 8_000_000, 6_000_000, 6_000_000, 8_000_000];

/** Solve one cube (facelet string) on the UD axis and return the move indices. */
function solveOne(facelets: string): number[] {
  const cubie = faceletsToCubie(facelets);
  const { flip, twist, slice, cp } = startCoords(cubie);
  return solveCube(flip, twist, slice, cp, cubie.ep);
}

/** Solve one cube (facelet string) and return the move indices. */
function solveCube(flip: number, twist: number, slice: number, cp: number, ep0: ArrayLike<number>): number[] {
  const h1 = Math.max(flipSlice[flip * SLICE_N + slice], twistSlice[twist * SLICE_N + slice]);
  startEp = Array.from(ep0 as ArrayLike<number>);
  for (let ti = 0; ti < TOTALS.length; ti++) {
    const total = TOTALS[ti];
    nodes = 0; aborted = false; nodeLimit = BUDGETS[ti];
    const d1min = Math.max(h1, total - 18);
    const d1max = Math.min(12, total);
    for (let d1 = d1min; d1 <= d1max; d1++) {
      found = null;
      if (phase1(flip, twist, slice, cp, 0, d1, total, -1, [])) return found as number[];
      if (aborted) break;
    }
  }
  // Fallback: keep lengthening with a large budget. Two-phase always finds one
  // well before 30, so this is a safety net, not a path the set should take.
  for (let total = 25; total <= 30; total++) {
    nodes = 0; aborted = false; nodeLimit = 8_000_000;
    for (let d1 = Math.max(h1, total - 18); d1 <= 12; d1++) {
      found = null;
      if (phase1(flip, twist, slice, cp, 0, d1, total, -1, [])) return found as number[];
      if (aborted) break;
    }
  }
  throw new Error('no solution found');
}

// ---------------------------------------------------------------------------
// Facelet string (Kociemba order: faces U R F D L B, nine facelets each, read row
// by row as the face is seen from outside) to cubie form.
// Corner positions URF UFL ULB UBR DFR DLF DBL DRB; edge positions
// UR UF UL UB DR DF DL DB FR FL BL BR. Each entry lists the facelet indices of the
// position, the U/D facelet first for corners, the U/D (F/B for middle edges) one
// first for edges.
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function faceletsToCubie(s: string): Cubie {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f0 = s[CORNER_FACELET[i][0]], f1 = s[CORNER_FACELET[i][1]], f2 = s[CORNER_FACELET[i][2]];
    let piece = -1;
    for (let j = 0; j < 8; j++) {
      const c = CORNER_COLOR[j];
      if ((c[0] === f0 || c[0] === f1 || c[0] === f2) &&
          (c[1] === f0 || c[1] === f1 || c[1] === f2) &&
          (c[2] === f0 || c[2] === f1 || c[2] === f2)) { piece = j; break; }
    }
    cp[i] = piece;
    co[i] = (f0 === 'U' || f0 === 'D') ? 0 : (f1 === 'U' || f1 === 'D') ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const f0 = s[EDGE_FACELET[i][0]], f1 = s[EDGE_FACELET[i][1]];
    let piece = -1;
    for (let j = 0; j < 12; j++) {
      const c = EDGE_COLOR[j];
      if ((c[0] === f0 && c[1] === f1) || (c[0] === f1 && c[1] === f0)) { piece = j; break; }
    }
    ep[i] = piece;
    // Oriented when the piece's first-listed colour sits on the position's first
    // facelet (the U/D facelet of a UD slot, the F/B facelet of a middle slot).
    eo[i] = (f0 === EDGE_COLOR[piece][0]) ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

/** The phase-1 coordinates of a cube. */
function startCoords(c: Cubie): { flip: number; twist: number; slice: number; cp: number } {
  let twist = 0;
  for (let i = 6; i >= 0; i--) twist = twist * 3 + c.co[i];
  let flip = 0;
  for (let i = 10; i >= 0; i--) flip = (flip << 1) | c.eo[i];
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return { flip, twist, slice: sliceFromPositions(pos), cp: permToCode(c.cp, 8, 0) };
}

// ---------------------------------------------------------------------------
// Whole-cube rotations, as facelet permutations. Rx cycles U->F->D->B->U (the FB
// axis becomes the solver's UD axis); Rz cycles U->L->D->R->U (the RL axis
// becomes the UD axis). img[i] is where the facelet at position i moves to.
// After rotating the stickers, the colours are relabelled by the same face
// permutation, so the centres are standard again and the result is a valid cube
// state. A move (face f, power p) of the rotated cube maps back to (invFace[f], p).
function buildRotImg(map: (f: number, r: number, c: number) => [number, number, number]): number[] {
  const img = new Array(54);
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const [f2, r2, c2] = map(f, r, c);
    img[9 * f + r * 3 + c] = 9 * f2 + r2 * 3 + c2;
  }
  return img;
}
const IMG_RX = buildRotImg((f, r, c) => {
  if (f === 0) return [2, r, c];
  if (f === 2) return [3, r, c];
  if (f === 3) return [5, 2 - r, 2 - c];
  if (f === 5) return [0, 2 - r, 2 - c];
  if (f === 1) return [1, 2 - c, r];
  return [4, c, 2 - r];
});
const IMG_RZ = buildRotImg((f, r, c) => {
  if (f === 0) return [4, 2 - c, r];
  if (f === 1) return [0, 2 - c, r];
  if (f === 4) return [3, 2 - c, r];
  if (f === 3) return [1, 2 - c, r];
  if (f === 2) return [2, 2 - c, r];
  return [5, c, 2 - r];
});
const LM_RX = [2, 1, 3, 5, 4, 0]; // U->F, R->R, F->D, D->B, L->L, B->U
const LM_RZ = [4, 0, 2, 1, 3, 5]; // U->L, R->U, F->F, D->R, L->D, B->B
const INV_FACE_RX = [5, 1, 0, 2, 4, 3]; // U->B, R->R, F->U, D->F, L->L, B->D
const INV_FACE_RZ = [1, 3, 2, 4, 0, 5]; // U->R, R->D, F->F, D->L, L->U, B->B

function rotateFacelets(s: string, img: number[], lm: number[]): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[img[i]] = FACES[lm[FACES.indexOf(s[i])]];
  return out.join('');
}

/** Solve one cube trying the UD, FB and RL axes; keep the shortest solution. */
function solveCubeAxes(facelets: string): number[] {
  const best = solveOne(facelets);
  if (best.length <= 19) return best;
  let cur = best;
  for (const [img, lm, inv] of [[IMG_RX, LM_RX, INV_FACE_RX], [IMG_RZ, LM_RZ, INV_FACE_RZ]] as const) {
    const rot = solveOne(rotateFacelets(facelets, img, lm));
    if (rot.length < cur.length) {
      cur = rot.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
      if (cur.length <= 19) break;
    }
  }
  return cur;
}

// ---------------------------------------------------------------------------
// Entry point.
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildCoordMoves();
buildPruningTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCubeAxes(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
