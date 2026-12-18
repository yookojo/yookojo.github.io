// Multi-robot path planning on the warehouse grid.
//
//  - bfsDistances: exact grid distances to a set of goal cells (used as a perfect static heuristic).
//  - ReservationTable: who is where, when. Vertex reservations (cell, t), edge reservations
//    (a -> b between t and t+1, used to forbid head-on swaps) and "parked forever" cells.
//  - planPath: space-time A* with wait actions (prioritized planning: each robot plans around
//    the reservations of the robots that planned before it).
//
// Pure ESM, no DOM, no randomness: identical inputs always give the identical path.

import { W, H } from './map.js';

const N = W * H;
const DX = [0, 1, 0, -1, 0]; // up, right, down, left, wait  (fixed order = deterministic ties)
const DY = [-1, 0, 1, 0, 0];

const idx = (x, y) => y * W + x;

/**
 * Multi-source BFS over 4-connected passable cells.
 * @param {Array<[number,number]>} goalCells
 * @param {(x:number,y:number)=>boolean} passable
 * @returns {Int32Array} distance per cell (y*W+x), -1 if unreachable
 */
export function bfsDistances(goalCells, passable) {
  const dist = new Int32Array(N).fill(-1);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  for (const [x, y] of goalCells) {
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const c = idx(x, y);
    if (dist[c] !== -1) continue;
    dist[c] = 0;
    queue[tail++] = c;
  }
  while (head < tail) {
    const c = queue[head++];
    const cx = c % W, cy = (c - cx) / W, d = dist[c] + 1;
    for (let k = 0; k < 4; k++) {
      const nx = cx + DX[k], ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const n = idx(nx, ny);
      if (dist[n] !== -1 || !passable(nx, ny)) continue;
      dist[n] = d;
      queue[tail++] = n;
    }
  }
  return dist;
}

/**
 * Space-time reservation table. Times are absolute simulation ticks.
 * A value of 0 in the maps means "reserved by more than one robot" (never free for anyone).
 */
export class ReservationTable {
  constructor() {
    this.vertex = new Map();   // t*N + cell -> robotId | 0
    this.edge = new Map();     // (t*N + from)*N + to -> robotId | 0   (move from->to between t and t+1)
    this.parked = new Map();   // cell -> [{ robotId, fromT }]
    this.last = new Map();     // cell -> Map(robotId -> latest reserved t)
    this.byRobot = new Map();  // robotId -> { v:[keys], e:[keys], p:[cells] }
    this.horizon = -Infinity;  // latest tick mentioned by any reservation (world is static after it)
  }

  _own(robotId) {
    let o = this.byRobot.get(robotId);
    if (!o) { o = { v: [], e: [], p: [] }; this.byRobot.set(robotId, o); }
    return o;
  }

  _put(map, key, robotId) {
    const cur = map.get(key);
    if (cur === undefined) map.set(key, robotId);
    else if (cur !== robotId) map.set(key, 0);
  }

  _reserveVertex(robotId, c, t) {
    const key = t * N + c;
    if (t > this.horizon) this.horizon = t;
    this._put(this.vertex, key, robotId);
    this._own(robotId).v.push(key);
    let m = this.last.get(c);
    if (!m) { m = new Map(); this.last.set(c, m); }
    const prev = m.get(robotId);
    if (prev === undefined || t > prev) m.set(robotId, t);
  }

  /** path[i] = [x,y] occupied at time t0+i. Consecutive distinct cells also reserve the edge. */
  reservePath(robotId, path, t0) {
    if (!path || !path.length) return;
    let prev = -1;
    for (let i = 0; i < path.length; i++) {
      const c = idx(path[i][0], path[i][1]);
      this._reserveVertex(robotId, c, t0 + i);
      if (prev !== -1 && prev !== c) {
        const key = ((t0 + i - 1) * N + prev) * N + c;
        this._put(this.edge, key, robotId);
        this._own(robotId).e.push(key);
      }
      prev = c;
    }
  }

  /** The robot sits on `cell` from `fromT` forever. */
  reserveParked(robotId, cell, fromT) {
    const c = idx(cell[0], cell[1]);
    let list = this.parked.get(c);
    if (!list) { list = []; this.parked.set(c, list); }
    list.push({ robotId, fromT });
    if (fromT > this.horizon) this.horizon = fromT;
    this._own(robotId).p.push(c);
  }

  clearRobot(robotId) {
    const o = this.byRobot.get(robotId);
    if (!o) return;
    // Rebuild touched keys from scratch for correctness when several robots shared a key.
    const touchedV = new Set(o.v), touchedE = new Set(o.e), touchedP = new Set(o.p);
    this.byRobot.delete(robotId);
    for (const k of touchedV) this.vertex.delete(k);
    for (const k of touchedE) this.edge.delete(k);
    for (const c of touchedP) {
      const list = (this.parked.get(c) || []).filter((p) => p.robotId !== robotId);
      if (list.length) this.parked.set(c, list); else this.parked.delete(c);
    }
    for (const [, m] of this.last) m.delete(robotId);
    for (const [rid, other] of this.byRobot) {
      for (const k of other.v) if (touchedV.has(k)) this._put(this.vertex, k, rid);
      for (const k of other.e) if (touchedE.has(k)) this._put(this.edge, k, rid);
    }
  }

  _parkedBlocks(c, t, robotId) {
    const list = this.parked.get(c);
    if (!list) return false;
    for (const p of list) if (p.robotId !== robotId && t >= p.fromT) return true;
    return false;
  }

  /** Vertex check: nobody else is on (x,y) at time t (parked robots included). */
  isFree(x, y, t, robotId) {
    const c = idx(x, y);
    const v = this.vertex.get(t * N + c);
    if (v !== undefined && v !== robotId) return false;
    return !this._parkedBlocks(c, t, robotId);
  }

  /** No swap: nobody else moves (x2,y2) -> (x1,y1) between t and t+1. */
  edgeFree(x1, y1, x2, y2, t, robotId) {
    const e = this.edge.get((t * N + idx(x2, y2)) * N + idx(x1, y1));
    return e === undefined || e === robotId;
  }

  /** Latest tick at which another robot holds (x,y); Infinity if someone else parks there; -Infinity if never. */
  lastReservedByOthers(x, y, robotId) {
    const c = idx(x, y);
    const list = this.parked.get(c);
    if (list) for (const p of list) if (p.robotId !== robotId) return Infinity;
    const m = this.last.get(c);
    let best = -Infinity;
    if (m) for (const [rid, t] of m) if (rid !== robotId && t > best) best = t;
    return best;
  }
}

// ---- binary min-heap over node ids, keyed by (f asc, g desc, id asc) ----
class NodeHeap {
  constructor(f, g) { this.a = []; this.f = f; this.g = g; }
  get size() { return this.a.length; }
  _less(i, j) {
    const f = this.f, g = this.g;
    if (f[i] !== f[j]) return f[i] < f[j];
    if (g[i] !== g[j]) return g[i] > g[j];
    return i < j;
  }
  push(n) {
    const a = this.a;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this._less(a[i], a[p])) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && this._less(a[l], a[m])) m = l;
        if (r < a.length && this._less(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Space-time A* with wait actions.
 * @param {object} o
 * @param {[number,number]} o.start          cell at time t0
 * @param {Array<[number,number]>} o.goals   candidate goal cells (any one will do)
 * @param {number} [o.t0=0]
 * @param {ReservationTable} [o.table]
 * @param {number} [o.robotId]
 * @param {(x:number,y:number)=>boolean} o.passable
 * @param {number} [o.maxT=300]              horizon, in ticks after t0
 * @param {boolean} [o.goalSafe=true]        require the goal cell to stay free from arrival onward
 *                                           (false = intermediate waypoint, e.g. a `via` leg)
 * @returns {Array<[number,number]>|null} path with path[0] = start, or null if none within maxT
 */
export function planPath({ start, goals, t0 = 0, table = null, robotId = -1, passable, maxT = 300, goalSafe = true }) {
  if (!start || !goals || !goals.length) return null;
  const pass = new Uint8Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (passable(x, y)) pass[idx(x, y)] = 1;
  // Cells another robot occupies from t0 forever are walls for this whole search (exact, and it makes
  // hopeless searches fail fast instead of exhausting the horizon).
  if (table) {
    for (const [c, list] of table.parked) {
      if (list.some((p) => p.robotId !== robotId && p.fromT <= t0)) pass[c] = 0;
    }
  }
  const s = idx(start[0], start[1]);
  pass[s] = 1; // the robot can always stay where it is (e.g. it is standing in a zone it may not re-enter)

  // Goal earliest-arrival thresholds: arriving at t is OK iff t > lastReservedByOthers(goal).
  const goalMin = new Map();
  const usableGoals = [];
  for (const [gx, gy] of goals) {
    if (gx < 0 || gy < 0 || gx >= W || gy >= H) continue;
    const c = idx(gx, gy);
    if (!pass[c] || goalMin.has(c)) continue;
    let minT = t0;
    if (goalSafe && table) {
      const last = table.lastReservedByOthers(gx, gy, robotId);
      if (last === Infinity) continue; // someone parks there forever
      minT = Math.max(t0, last + 1);
    }
    if (minT - t0 > maxT) continue;
    goalMin.set(c, minT);
    usableGoals.push([gx, gy]);
  }
  if (!usableGoals.length) return null;

  const h = bfsDistances(usableGoals, (x, y) => pass[idx(x, y)] === 1);
  if (h[s] < 0) return null;

  // After the table's last reservation nothing changes any more, so (cell, t) and (cell, t') with
  // t, t' >= that tick are equivalent: collapse them (exact pruning; bounds hopeless searches).
  let lastG = 0;
  const horizon = table ? table.horizon : -Infinity;
  if (horizon !== -Infinity) {
    let gmMax = 0;
    for (const v of goalMin.values()) gmMax = Math.max(gmMax, v - t0);
    lastG = Math.min(maxT, Math.max(0, horizon - t0 + 1, gmMax));
  }
  const T = lastG;                      // layers 0..lastG-1 are exact (cell, g) states
  const seen = new Uint8Array(N * Math.max(T, 1));
  const colBest = new Int32Array(N).fill(0x7fffffff); // collapsed layer g >= lastG: best g per cell
  // node storage (grows as needed)
  let cap = 4096;
  let nCell = new Int32Array(cap), nG = new Int32Array(cap), nF = new Int32Array(cap), nPar = new Int32Array(cap);
  let count = 0;
  const heap = new NodeHeap(null, null);
  const addNode = (cell, g, parent) => {
    if (count === cap) {
      cap *= 2;
      const grow = (a) => { const b = new Int32Array(cap); b.set(a); return b; };
      nCell = grow(nCell); nG = grow(nG); nF = grow(nF); nPar = grow(nPar);
    }
    nCell[count] = cell; nG[count] = g; nF[count] = g + h[cell]; nPar[count] = parent;
    heap.f = nF; heap.g = nG;
    heap.push(count);
    return count++;
  };

  if (T > 0) seen[s * T] = 1; else colBest[s] = 0;
  addNode(s, 0, -1);

  while (heap.size) {
    const n = heap.pop();
    const c = nCell[n], g = nG[n], t = t0 + g;
    if (g >= lastG && g > colBest[c]) continue; // stale entry in the collapsed layer
    const gm = goalMin.get(c);
    if (gm !== undefined && t >= gm) {
      const out = [];
      for (let k = n; k !== -1; k = nPar[k]) { const cc = nCell[k]; out.push([cc % W, (cc - (cc % W)) / W]); }
      return out.reverse();
    }
    if (g >= maxT) continue;
    const cx = c % W, cy = (c - cx) / W, ng = g + 1, nt = t + 1;
    for (let k = 0; k < 5; k++) {
      const nx = cx + DX[k], ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const nc = idx(nx, ny);
      if (!pass[nc] || h[nc] < 0) continue;
      let sk = -1;
      if (ng < lastG) { sk = nc * T + ng; if (seen[sk]) continue; } else if (colBest[nc] <= ng) continue;
      if (table) {
        if (!table.isFree(nx, ny, nt, robotId)) continue;
        if (k < 4 && !table.edgeFree(cx, cy, nx, ny, t, robotId)) continue;
      }
      if (sk >= 0) seen[sk] = 1; else colBest[nc] = ng;
      addNode(nc, ng, n);
    }
  }
  return null;
}

/** Helper for callers: reserve a robot's remaining path and then park it at the end forever. */
export function reserveRobot(table, robotId, path, t0) {
  table.reservePath(robotId, path, t0);
  table.reserveParked(robotId, path[path.length - 1], t0 + path.length - 1);
}
