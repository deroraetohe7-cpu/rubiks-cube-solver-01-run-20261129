// Rubik's Cube solver — an original two-phase (Kociemba) solver written for
// make.fun's rubiks-cube-solver-01-run-20261129 bounty.
//
// The program reads every /input/<id>/cube.txt (a 54-letter facelet string in
// Kociemba order, faces U R F D L B) and writes /output/<id>/solution.txt with
// a move string that solves the cube, as short as the search finds within a
// fixed, deterministic node budget. No wall clock is read anywhere: the search
// is bounded by work (nodes visited), so two executions write the same bytes.
//
// Method (implemented from scratch in this file):
//   * cubie model: corner/edge permutation + orientation;
//   * phase 1 (IDA*): reach the subgroup G1 where corners and edges are
//     oriented and the four UD-slice edges sit in the slice, guided by
//     PAIRED pruning tables for (corner twist, slice) and (edge flip,
//     slice): a pair's distance is nearly exact, where a single
//     coordinate's distance underestimates by several moves, so the
//     search tree stays small;
//   * phase 2 (IDA*): solve inside G1 with the ten half-turn/quarter-turn
//     moves of U, D, R2, L2, F2, B2, guided by paired pruning tables for
//     (corner permutation, slice permutation) and (edge permutation,
//     slice permutation);
//   * the search enumerates phase-1 solutions at increasing depth and runs
//     phase 2 on each, keeping the shortest total, until the node budget
//     for the cube is spent.
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model
// ---------------------------------------------------------------------------
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL
// DB FR FL BL BR (0..11). A state is cp[8], co[8], ep[12], eo[12].
export const FACES = 'URFDLB';

// The six face turns, as cubie permutations and orientation changes. A move
// is applied as "state times turn": newcp[to] = oldcp[turn.cp[to]] and
// newco[to] = (oldco[turn.cp[to]] + turn.co[to]) mod 3, likewise edges.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

export interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

export function solvedCubie(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

export function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Applies one basic face turn (face 0..5) to the state, in place.
export function applyBasic(c: Cubie, face: number): void {
  const m = BASIC[face];
  const cp = new Array(8); const co = new Array(8);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[m.cp[i]]; co[i] = (c.co[m.cp[i]] + m.co[i]) % 3; }
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[m.ep[i]]; eo[i] = (c.eo[m.ep[i]] + m.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Move numbers: face * 3 + power, power 0 = quarter turn, 1 = half turn,
// 2 = counter-quarter turn. Applies move m in place.
export function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}

export function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// Facelet indices (0-based, faces U R F D L B, nine facelets each) of each
// corner and edge position, from the net in the task description.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a 54-letter facelet string names, or null when it names no cube.
export function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const cols = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(cols);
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
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

export function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates and move tables
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Small binomial coefficients C(n, k) for 0 <= n <= 12.
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 12; k++) BINOM[n][k] = (k > n) ? 0 : (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
const Cnk = (n: number, k: number): number => (n < 0 || k < 0 || k > n) ? 0 : BINOM[n][k];

// Corner twist: base-3 number of co[0..6]; co[7] follows from the sum being
// 0 mod 3. Edge flip: base-2 number of eo[0..10]; eo[11] follows from even
// parity. Slice: colex rank of the four positions holding a UD-slice edge
// (ep value 8..11) among the twelve slots.
export function twistEncode(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
export function twistDecode(t: number, co: number[]): void {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
export function flipEncode(eo: number[]): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
export function flipDecode(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = s % 2;
}
export function sliceEncode(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  // Colex rank, reversed so the solved cube (slice edges in the last four
  // slots) is 0: rank = 494 - (C(p0,1) + C(p1,2) + C(p2,3) + C(p3,4)).
  return 494 - (Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4));
}
export function sliceDecode(idx: number, ep: number[]): void {
  // Rebuild an edge permutation whose slice edges sit at the ranked
  // positions (slice edges in order 8..11 there, other edges in order
  // 0..7 elsewhere); only the slice positions matter for this coordinate.
  let rem = 494 - idx;
  const pos: number[] = [];
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (Cnk(p + 1, k) <= rem) p++;
    pos.push(p);
    rem -= Cnk(p, k);
  }
  pos.sort((a, b) => a - b);
  let s = 8; let o = 0;
  for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? s++ : o++;
}

// Lehmer-code permutation coordinates.
export function permEncode(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
export function permDecode(idx: number, n: number, p: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
}

// Phase-2 coordinates of a G1 state: corner permutation (8!), permutation of
// the eight non-slice edges among slots 0..7 (8!), permutation of the four
// slice edges among slots 8..11 (4!).
export function cornerPermEncode(cp: number[]): number { return permEncode(cp, 8); }
export function edgePerm8Encode(ep: number[]): number { return permEncode(ep.slice(0, 8), 8); }
export function slicePermEncode(ep: number[]): number {
  return permEncode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
}

// The ten phase-2 moves: quarter and half turns of U and D, half turns of
// R, L, F, B.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Move tables, built once by decoding each coordinate, applying the move to
// the cubie state and encoding back. Tables are flat: table[coord * n + m].
function buildTwistMove(): Uint16Array {
  const t = new Uint16Array(2187 * 18);
  const c = solvedCubie();
  for (let v = 0; v < 2187; v++) {
    twistDecode(v, c.co);
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      t[v * 18 + m] = twistEncode(d.co);
    }
  }
  return t;
}
function buildFlipMove(): Uint16Array {
  const t = new Uint16Array(2048 * 18);
  const c = solvedCubie();
  for (let v = 0; v < 2048; v++) {
    flipDecode(v, c.eo);
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      t[v * 18 + m] = flipEncode(d.eo);
    }
  }
  return t;
}
function buildSliceMove(): Uint16Array {
  const t = new Uint16Array(495 * 18);
  const c = solvedCubie();
  for (let v = 0; v < 495; v++) {
    sliceDecode(v, c.ep);
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      t[v * 18 + m] = sliceEncode(d.ep);
    }
  }
  return t;
}
function buildCornerPermMove(): Uint16Array {
  const t = new Uint16Array(40320 * 10);
  const c = solvedCubie();
  for (let v = 0; v < 40320; v++) {
    permDecode(v, 8, c.cp);
    for (let k = 0; k < 10; k++) {
      const d = cloneCubie(c);
      applyMove(d, P2_MOVES[k]);
      t[v * 10 + k] = cornerPermEncode(d.cp);
    }
  }
  return t;
}
function buildEdgePerm8Move(): Uint16Array {
  const t = new Uint16Array(40320 * 10);
  const c = solvedCubie();
  for (let v = 0; v < 40320; v++) {
    const p: number[] = [];
    permDecode(v, 8, p);
    for (let i = 0; i < 8; i++) c.ep[i] = p[i];
    for (let i = 8; i < 12; i++) c.ep[i] = i;
    for (let k = 0; k < 10; k++) {
      const d = cloneCubie(c);
      applyMove(d, P2_MOVES[k]);
      t[v * 10 + k] = edgePerm8Encode(d.ep);
    }
  }
  return t;
}
function buildSlicePermMove(): Uint16Array {
  const t = new Uint16Array(24 * 10);
  const c = solvedCubie();
  for (let v = 0; v < 24; v++) {
    const p: number[] = [];
    permDecode(v, 4, p);
    for (let i = 0; i < 8; i++) c.ep[i] = i;
    for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
    for (let k = 0; k < 10; k++) {
      const d = cloneCubie(c);
      applyMove(d, P2_MOVES[k]);
      t[v * 10 + k] = slicePermEncode(d.ep);
    }
  }
  return t;
}

// Breadth-first distances from the solved coordinate, over the given moves.
function bfsPrune(size: number, table: Uint16Array, nMoves: number): Int8Array {
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0; let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const nd = dist[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const ns = table[s * nMoves + m];
      if (dist[ns] < 0) { dist[ns] = nd; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Breadth-first distances over a PAIR of coordinates (index a * sizeB + b):
// the distance of the pair is far tighter than the max of the two separate
// distances, because the pair tracks how the coordinates move together. The
// phase-1 pairs (twist, slice) and (flip, slice) and the phase-2 pairs
// (corner perm, slice perm) and (edge perm, slice perm) are what make the
// search fast: a single coordinate's distance underestimates the true
// distance by several moves, a pair's by about one.
function bfsPair(sizeA: number, sizeB: number, moveA: Uint16Array, moveB: Uint16Array,
                 nMoves: number): Uint8Array {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0; let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const nd = dist[s] + 1;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[ns] === 255) { dist[ns] = nd; queue[tail++] = ns; }
    }
  }
  return dist;
}

interface Tables {
  twistMove: Uint16Array; flipMove: Uint16Array; sliceMove: Uint16Array;
  cpMove: Uint16Array; epMove: Uint16Array; spMove: Uint16Array;
  // Paired pruning tables: twistSlice[twist * 495 + slice],
  // flipSlice[flip * 495 + slice], cpSlice[cp * 24 + slicePerm],
  // epSlice[edgePerm * 24 + slicePerm].
  twistSlice: Uint8Array; flipSlice: Uint8Array;
  cpSlice: Uint8Array; epSlice: Uint8Array;
}

export function buildTables(): Tables {
  const twistMove = buildTwistMove();
  const flipMove = buildFlipMove();
  const sliceMove = buildSliceMove();
  const cpMove = buildCornerPermMove();
  const epMove = buildEdgePerm8Move();
  const spMove = buildSlicePermMove();
  return {
    twistMove, flipMove, sliceMove, cpMove, epMove, spMove,
    twistSlice: bfsPair(2187, 495, twistMove, sliceMove, 18),
    flipSlice: bfsPair(2048, 495, flipMove, sliceMove, 18),
    cpSlice: bfsPair(40320, 24, cpMove, spMove, 10),
    epSlice: bfsPair(40320, 24, epMove, spMove, 10),
  };
}

// True for the ten phase-2 moves (U, U2, U', D, D2, D', R2, L2, F2, B2).
const IS_P2 = new Uint8Array(18);
for (const m of P2_MOVES) IS_P2[m] = 1;

// Merge adjacent turns of the same face (U U -> U2, U U' -> cancel, ...),
// repeated until no two neighbours share a face. This also fixes the
// phase-1/phase-2 boundary, where the two halves may end and start on the
// same face.
export function simplifyMoves(moves: number[]): number[] {
  let cur = moves.slice();
  for (;;) {
    const out: number[] = [];
    let changed = false;
    for (const m of cur) {
      const last = out[out.length - 1];
      if (last !== undefined && (last / 3 | 0) === (m / 3 | 0)) {
        const sum = (last % 3) + (m % 3);
        out.pop();
        // quarter(0) + quarter(0) = half(1); quarter + half = counter(2);
        // half + half = cancel; counter + counter = half; counter + half = quarter.
        const combined = sum === 0 ? 1 : sum === 1 ? 2 : sum === 2 ? -1 : sum === 3 ? 0 : 1;
        if (combined >= 0) out.push(((m / 3) | 0) * 3 + combined);
        changed = true;
      } else {
        out.push(m);
      }
    }
    cur = out;
    if (!changed) return cur;
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
// Opposite face of U R F D L B. Opposite-face turns commute, so a search
// only keeps one order of each opposite pair (the lower-numbered face first).
const OPP = [3, 4, 5, 0, 1, 2];

export class Solver {
  private t: Tables;
  nodes = 0;
  private nodeLimit = 0;
  private stop = false;
  private solutions = 0;
  private solCap = 20000;
  // Nodes one phase-2 call may spend before the candidate is abandoned.
  private p2NodeCap = 100000;
  private callLimit = 0;
  private callAbort = false;


  constructor(tables: Tables) { this.t = tables; }

  // Phase-1 DFS: enumerate G1 states reachable in exactly `depth` moves,
  // calling onSolution with each move sequence found. Returns false when the
  // enumeration must stop (node budget spent or solution cap reached). A
  // solution whose last move is itself a phase-2 move is skipped: phase-2
  // moves preserve G1 membership, so its prefix is a shorter phase-1
  // solution to another G1 state, and the same total is found from there
  // with that move as phase 2's first move.
  private p1(tw: number, fl: number, sl: number, depth: number, prevFace: number,
             seq: number[], onSolution: (s: number[]) => void): boolean {
    this.nodes++;
    if (this.nodes >= this.nodeLimit) { this.stop = true; return false; }
    const t = this.t;
    const h = Math.max(t.twistSlice[tw * 495 + sl], t.flipSlice[fl * 495 + sl]);
    if (h > depth) return true;
    if (depth === 0) {
      if (tw === 0 && fl === 0 && sl === 0) {
        if (seq.length === 0 || !IS_P2[seq[seq.length - 1]]) {
          onSolution(seq);
          this.solutions++;
          return this.solutions < this.solCap && !this.stop;
        }
      }
      return true;
    }
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP[f] === prevFace && f > prevFace) continue;
      seq.push(m);
      const ok = this.p1(t.twistMove[tw * 18 + m], t.flipMove[fl * 18 + m],
                         t.sliceMove[sl * 18 + m], depth - 1, f, seq, onSolution);
      seq.pop();
      if (!ok) return false;
    }
    return true;
  }

  // Phase-2 DFS at a fixed depth limit; returns true when the state is solved
  // in exactly that many moves, leaving the moves in seq. With the paired
  // pruning tables the heuristic is nearly exact, so iterative deepening
  // over the depth (see p2Search) is cheap: the failed depths are pruned
  // hard instead of being re-proved move by move.
  private p2(cp: number, ep: number, sp: number, depth: number, prevFace: number,
             seq: number[]): boolean {
    this.nodes++;
    if (this.nodes >= this.nodeLimit) { this.stop = true; return false; }
    if (this.callLimit > 0 && this.nodes >= this.callLimit) { this.callAbort = true; return false; }
    const t = this.t;
    const h = Math.max(t.cpSlice[cp * 24 + sp], t.epSlice[ep * 24 + sp]);
    if (h > depth) return false;
    if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP[f] === prevFace && f > prevFace) continue;
      seq.push(m);
      if (this.p2(t.cpMove[cp * 10 + k], t.epMove[ep * 10 + k],
                   t.spMove[sp * 10 + k], depth - 1, f, seq)) return true;
      seq.pop();
      if (this.stop) return false;
    }
    return false;
  }

  // Phase-2 iterative deepening from its lower bound up to maxDepth: the
  // shortest solution for this candidate, or null. Abandons the candidate
  // when it spends its per-call node cap, so one hard candidate cannot eat
  // the cube's budget; the caller then tries the next phase-1 solution.
  private p2Search(cp: number, ep: number, sp: number, maxDepth: number): number[] | null {
    const t = this.t;
    const lb = Math.max(t.cpSlice[cp * 24 + sp], t.epSlice[ep * 24 + sp]);
    this.callLimit = this.nodes + this.p2NodeCap;
    this.callAbort = false;
    for (let d = lb; d <= maxDepth; d++) {
      const seq: number[] = [];
      if (this.p2(cp, ep, sp, d, -1, seq)) {
        this.callLimit = 0;
        return seq;
      }
      if (this.stop || this.callAbort) break;
    }
    this.callLimit = 0;
    return null;
  }

  // Solve one cube. `allowance` is the node budget for this cube; `maxLen`
  // caps the solution length accepted. The cap starts tight (23, so the
  // first solution is at most 22 moves, the house baseline's cap): a loose
  // cap lets the depth-first phase-2 search dive to a very long first
  // solution, and every later improvement then has to climb down from it.
  // Each solution found tightens the cap for the candidates after it.
  solve(cube: Cubie, allowance: number, maxLen = 23): number[] | null {
    // A solved cube needs no search at all: return the empty solution
    // without spending any of the cube's node allowance.
    if (isSolved(cube)) return [];
    const t = this.t;
    this.nodeLimit = this.nodes + allowance;
    this.stop = false;
    const tw0 = twistEncode(cube.co);
    const fl0 = flipEncode(cube.eo);
    const sl0 = sliceEncode(cube.ep);
    let best = maxLen;
    let bestSeq: number[] | null = null;
    const h1 = Math.max(t.twistSlice[tw0 * 495 + sl0], t.flipSlice[fl0 * 495 + sl0]);
    const seq: number[] = [];
    for (let d1 = h1; d1 < best && !this.stop; d1++) {
      this.solutions = 0;
      this.p1(tw0, fl0, sl0, d1, -1, seq, (s1) => {
        if (this.stop) return;
        const g = cloneCubie(cube);
        for (const m of s1) applyMove(g, m);
        const cp = cornerPermEncode(g.cp);
        const ep = edgePerm8Encode(g.ep);
        const sp = slicePermEncode(g.ep);
        const lb2 = Math.max(t.cpSlice[cp * 24 + sp], t.epSlice[ep * 24 + sp]);
        if (d1 + lb2 >= best) return;
        const s2 = this.p2Search(cp, ep, sp, best - 1 - d1);
        if (s2 !== null) {
          const total = simplifyMoves(s1.concat(s2));
          if (total.length < best) { best = total.length; bestSeq = total; }
        }
      });
    }
    return bestSeq;
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
// Total node budget for the whole set, split evenly across the cubes still
// unsolved so that unused budget rolls over to later cubes. The budget is a
// count of search nodes, never the clock, so the output is deterministic.
// 200M nodes runs in ~10 s on this machine (table build ~1 s + search);
// the grader's 60 s wall leaves ample margin even on a slower CPU.
const TOTAL_NODES = 200000000;

export function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const tables = buildTables();
  const solver = new Solver(tables);

  // Empty the output directory's children (never the directory itself: in
  // the grader it is a mounted volume), then write into it.
  mkdirSync(outputDir, { recursive: true });
  for (const entry of readdirSync(outputDir)) {
    rmSync(join(outputDir, entry), { recursive: true, force: true });
  }

  const ids = readdirSync(inputDir).sort();
  let remaining = TOTAL_NODES;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const cube = fromFacelets(readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const allowance = Math.ceil(remaining / (ids.length - i));
    let moves = solver.solve(cube, allowance);
    if (moves === null) {
      // Last resort: accept any solution up to 24 moves on a fresh budget.
      moves = solver.solve(cube, 5000000, 24);
    }
    remaining = Math.max(0, TOTAL_NODES - solver.nodes);
    const dir = join(outputDir, id);
    mkdirSync(dir, { recursive: true });
    // The grader collects the outputs as another user, so leave every file
    // world-readable and every folder world-executable (writeFileSync's mode
    // is masked by the umask, so set the modes explicitly).
    chmodSync(dir, 0o755);
    const text = (moves ?? []).map(moveName).join(' ') + '\n';
    const path = join(dir, 'solution.txt');
    writeFileSync(path, text);
    chmodSync(path, 0o644);
  }
}

const isMain = process.argv[1] !== undefined &&
  (process.argv[1].endsWith('/main.ts') || process.argv[1].endsWith('/main.js'));
if (isMain) main();
