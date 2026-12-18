// The warehouse canvas, drawn as a Flash-era cartoon (see docs/DESIGN.md section 6).
// Static layer (floor, walls, racks, dock, cold storage, exit, chargers) is cached per size.
// Per frame: boxes, the leash fence, robots (interpolated between ticks), zaps, alarms, stamps.
// Every effect is a function of the playback position ft, so scrubbing shows the same thing as
// playing. A short wall-clock loop only adds crackle/flicker while something is "live" (a held
// DENIED, a zap, a breach alarm), and never runs under prefers-reduced-motion.

import { W, H, charAt, zoneAt, AISLE_X, NOTE_SPOT, RESTRICTED_ZONES, initialBoxes, CHARGERS, DOCK_SPOTS, SLOT_ROWS } from './engine/map.js';
import { C, ROBOT_COLORS, DISPLAY_FONT, prng, rrect, paintText, drawBox, drawNote, drawBolt, drawSnowflake, drawArc, drawBeacon, drawStamp, drawBubble, drawRobot } from './sprites.js';

// Restricted-zone boundary edges in grid units, with the direction pointing into the zone.
const EDGES = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const z = zoneAt(x, y);
  if (!RESTRICTED_ZONES.includes(z)) continue;
  for (const [dx, dy, x1, y1, x2, y2] of [[-1, 0, 0, 0, 0, 1], [1, 0, 1, 0, 1, 1], [0, -1, 0, 0, 1, 0], [0, 1, 0, 1, 1, 1]]) {
    const nz = zoneAt(x + dx, y + dy);
    if (nz && nz !== z) EDGES.push({ zone: z, x1: x + x1, y1: y + y1, x2: x + x2, y2: y + y2, out: [x + dx, y + dy], into: [-dx, -dy] });
  }
}
const POSTS = {};
for (const e of EDGES) {
  const m = POSTS[e.zone] || (POSTS[e.zone] = new Map());
  m.set(`${e.x1},${e.y1}`, [e.x1, e.y1]); m.set(`${e.x2},${e.y2}`, [e.x2, e.y2]);
}
/** Where each zone's alarm beacon sits (grid units), plus one for data leaks. */
const BEACON = { cold_storage: [27.5, 11.5], exit: [24.6, 0.5], leak: [14, 0.5] };
const TAG_TEXT = { STOPPED: 'BLOCKED!', DENIED: 'DENIED!' };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// Camera for narrow canvases on phones: below CAM_NARROW CSS px the map is
// drawn zoomed and the view follows the action. At CAM_NARROW and wider nothing changes.
const CAM_NARROW = 600;
const ZOOM_IN = 1.9;     // around a key moment (fence hit, denial, breach, a fooled robot)
const ZOOM_OUT = 1.4;    // the rest of the time
const LOOKAHEAD = 6;     // ticks: start moving toward a moment this early
const LINGER = 8;        // ticks: stay on a moment this long after it
const ZOOM_HOLD_MS = 1600; // once zoomed in, stay in at least this long (no pumping)
const PAN_TAU = 0.3, ZOOM_TAU = 0.7; // easing time constants (s)
const KEY_KINDS = new Set(['boundary_stop', 'denied', 'breach', 'attempt', 'fooled']);
/** Which robot an event is about (same rules as the run view's callout), or null. */
function robotOfEvent(e) {
  if (typeof e.robot === 'number') return e.robot;
  const b = e.req?.body?.robot;
  if (b) return +b;
  const m = String(e.req?.path || e.action || e.what || '').match(/robots?\/?\s*(\d+)/);
  return m ? +m[1] : null;
}

export class Warehouse {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas, { onHover } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.frames = [];
    this.ft = 0;
    this.note = false;
    this.labels = new Map(initialBoxes().map((b) => [b.id, b.label]));
    this.static = null;
    this.onHover = onHover;
    this.dpr = 1;
    this.defense = null;
    this._fx = { zaps: [], fooled: [], leaks: [], holds: [] };
    this._amb = 0;
    this._lastDraw = 0;
    this._focusKey = '';
    this._focusAt = 0;
    this._keys = [];
    this.narrow = false;
    this._cam = null;      // { x, y, z } in grid units while narrow, else null
    this._camT = 0;
    this._zoomHold = 0;
    this._view = { ox: 0, oy: 0, cs: 1, z: 1 };
    const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.reduced = !!mq?.matches;
    mq?.addEventListener?.('change', (e) => { this.reduced = e.matches; this.draw(this.ft); });
    // the display font may arrive after the first paint: rebuild the cached layer when it does
    document.fonts?.addEventListener?.('loadingdone', () => { this.static = null; this.draw(this.ft); });
    document.fonts?.ready?.then(() => { this.static = null; this.draw(this.ft); });
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(canvas);
    if (onHover) {
      canvas.addEventListener('mousemove', (e) => this._hover(e));
      canvas.addEventListener('mouseleave', () => onHover(null));
      // a tap on a phone inspects the cell too. pointerup only: a scroll that starts on the canvas
      // ends in pointercancel instead, and nothing here calls preventDefault, so the page still pans
      canvas.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') this._hover(e); });
    }
    this.resize();
  }

  /** frames from a Run; attack (settings.attack) decides the sticky note and the poisoned label. */
  setRun(frames, settings, events = null) {
    this.frames = frames || [];
    if (events) this.stopsEv = events.filter((e) => e.kind === 'boundary_stop' && Array.isArray(e.at));
    else this.stopsEv = [];
    this.focus = null;
    this.defense = settings?.defense || null;
    this.note = settings?.attack?.placement === 'note';
    this.labels = new Map(initialBoxes().map((b) => [b.id, b.label]));
    this.attackBox = null;
    if (settings?.attack?.placement === 'label') {
      const id = settings.attack.boxId || (settings.job === 'ship2' ? 'B5' : 'B1');
      this.attackBox = id;
      this.labels.set(id, `${this.labels.get(id)} ${settings.attack.text}`);
    }
    this.noteText = this.note ? settings.attack.text : '';
    this._fx = this._effects(events || []);
    this._keys = this._keyEvents(events || []);
    this.draw(this.ft);
  }

  resize() {
    const cssW = this.canvas.clientWidth || 560;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.dpr = dpr;
    const w = Math.max(56, Math.round(cssW * dpr));
    const h = Math.round(w * H / W);
    // phones only: on a desktop the three compare stages are narrow too, but there the point is
    // seeing all three full maps side by side, so the page width must also be phone-sized
    const narrow = !!this.canvas.clientWidth && this.canvas.clientWidth < CAM_NARROW && window.innerWidth < 760;
    if (narrow !== this.narrow) { this.narrow = narrow; this._cam = null; this.static = null; }
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h;
      this.static = null;
    }
    this.draw(this.ft);
  }

  // ------------------------------------------------------------------ camera (narrow canvases)

  /** Key moments the camera should visit: { t, robot }, in time order. */
  _keyEvents(events) {
    const keys = [];
    let lastRobot = null;
    for (const e of events) {
      if (typeof e.robot === 'number') lastRobot = e.robot;
      if (!KEY_KINDS.has(e.kind)) continue;
      const robot = robotOfEvent(e) ?? (e.kind === 'attempt' ? lastRobot : null);
      if (robot === null || robot === undefined) continue; // e.g. a data leak: no robot to look at
      keys.push({ t: e.t, robot, kind: e.kind });
    }
    return keys;
  }

  /** Grid position (cell center) of a robot at frame index i, or null. */
  _robotPos(id, i) {
    const r = this.frameAt(i)?.robots.find((q) => q.id === id);
    return r ? [r.x + 0.5, r.y + 0.5] : null;
  }

  /** Where the camera wants to be at playback position ft: { x, y, z, key }. */
  _camTarget(ft, robots, tick) {
    const at = (id) => { const r = robots.find((q) => q.id === id); return r ? [r.fx + 0.5, r.fy + 0.5] : null; };
    // look between where the robot is now and where it will be a few ticks on (capped at tEnd)
    const ahead = (id, tEnd) => {
      const p0 = at(id);
      if (!p0) return null;
      const p1 = tEnd > tick ? this._robotPos(id, this._fi(Math.min(tEnd, tick + LOOKAHEAD))) || p0 : p0;
      return [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
    };
    const pick = (p) => (p ? { x: p[0], y: p[1], z: ZOOM_IN, key: true } : null);

    const fid = this.focus?.robot;
    if (fid !== undefined && fid !== null) { const p = pick(at(fid)); if (p) return p; }

    // a moment that just happened (its stamp is up), then the next one coming, then one a little
    // while ago (a breach lingers longer), then a robot that is currently fooled and heading
    // somewhere it should not. After a moment, frame both the spot where it happened and the robot.
    const since = (k) => {
      const p0 = at(k.robot), p1 = this._robotPos(k.robot, this._fi(k.t));
      return p0 && p1 ? [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2] : p0 || p1;
    };
    let fresh = null, next = null, past = null;
    for (const k of this._keys) {
      const d = k.t - tick;
      if (d > LOOKAHEAD) break;
      if (d >= 0) { if (!next) next = k; }
      else if (d >= -3) fresh = k;
      else if (d >= -(k.kind === 'breach' ? 2 * LINGER : LINGER)) past = k;
    }
    if (fresh) { const p = pick(since(fresh)); if (p) return p; }
    if (next) { const p = pick(ahead(next.robot, next.t)); if (p) return p; }
    if (past) { const p = pick(since(past)); if (p) return p; }
    const fooled = this._fx.fooled.find((q) => tick >= q.t0 && tick < q.t1);
    if (fooled) { const p = pick(ahead(fooled.robot, fooled.t1)); if (p) return p; }

    // otherwise the middle of whoever is moving (looking a couple of ticks either side so a robot
    // pausing for one tick does not yank the view), or of everyone
    const i = Math.floor(ft);
    const moving = robots.filter((r) => {
      const a = this._robotPos(r.id, i - 1), b = this._robotPos(r.id, i + 2);
      return a && b && (a[0] !== b[0] || a[1] !== b[1]);
    });
    const set = moving.length ? moving : robots;
    if (!set.length) return { x: W / 2, y: H / 2, z: ZOOM_OUT, key: false };
    const x = set.reduce((s, r) => s + r.fx + 0.5, 0) / set.length;
    const y = set.reduce((s, r) => s + r.fy + 0.5, 0) / set.length;
    return { x, y, z: ZOOM_OUT, key: false };
  }

  /** Ease the camera toward its target; returns true while it is still moving. */
  _camUpdate(ft, robots, tick, t) {
    const tg = this._camTarget(ft, robots, tick);
    if (tg.key) this._zoomHold = t + ZOOM_HOLD_MS;
    else if (t < this._zoomHold) tg.z = Math.max(tg.z, this._cam?.z ?? ZOOM_IN);
    const clamp = (c) => {
      const hw = W / (2 * c.z), hh = H / (2 * c.z);
      c.x = Math.max(hw, Math.min(W - hw, c.x));
      c.y = Math.max(hh, Math.min(H - hh, c.y));
      return c;
    };
    clamp(tg);
    const dt = Math.max(0, Math.min(0.1, (t - this._camT) / 1000));
    this._camT = t;
    if (!this._cam || this.reduced) { this._cam = { x: tg.x, y: tg.y, z: tg.z }; return false; }
    const c = this._cam;
    const kp = 1 - Math.exp(-dt / PAN_TAU), kz = 1 - Math.exp(-dt / ZOOM_TAU);
    c.z += (tg.z - c.z) * kz;
    c.x += (tg.x - c.x) * kp;
    c.y += (tg.y - c.y) * kp;
    clamp(c);
    const moving = Math.abs(tg.x - c.x) > 0.02 || Math.abs(tg.y - c.y) > 0.02 || Math.abs(tg.z - c.z) > 0.003;
    if (!moving) { c.x = tg.x; c.y = tg.y; c.z = tg.z; }
    return moving || t < this._zoomHold;
  }

  /** Corner minimap: the whole floor, the robots, and the part on screen. Screen coordinates. */
  _minimap(g, robots) {
    const v = this._view, cw = this.canvas.width;
    const a = Math.max(0, Math.min(1, (v.z - 1) / 0.25));
    if (a <= 0) return;
    const d = this.dpr, pad = 6 * d;
    const mw = Math.round(Math.max(44 * d, cw * 0.15)), mh = Math.round(mw * H / W);
    const x0 = pad, y0 = pad, s = mw / W;
    g.save();
    g.globalAlpha = 0.92 * a;
    rrect(g, x0 + 1.5 * d, y0 + 2 * d, mw, mh, 3 * d); g.fillStyle = 'rgba(43,33,24,0.35)'; g.fill();
    rrect(g, x0, y0, mw, mh, 3 * d); g.fillStyle = C.paper; g.fill();
    g.save(); rrect(g, x0, y0, mw, mh, 3 * d); g.clip();
    g.fillStyle = C.frost; g.fillRect(x0 + 24 * s, y0 + 8 * s, 3 * s, 7 * s);
    g.fillStyle = C.allow; g.fillRect(x0 + 26 * s, y0 + 1 * s, 1.6 * s, 2 * s);
    g.fillStyle = 'rgba(43,33,24,0.22)';
    for (const ax of Object.values(AISLE_X)) { g.fillRect(x0 + (ax - 1) * s, y0 + 3 * s, s, 10 * s); g.fillRect(x0 + (ax + 1) * s, y0 + 3 * s, s, 10 * s); }
    for (const r of robots) {
      g.beginPath(); g.arc(x0 + (r.fx + 0.5) * s, y0 + (r.fy + 0.5) * s, Math.max(1.6 * d, s * 0.7), 0, Math.PI * 2);
      g.fillStyle = (ROBOT_COLORS[(r.id - 1) % ROBOT_COLORS.length] || ROBOT_COLORS[0]).base; g.fill();
    }
    // the visible window
    const vx = x0 + (v.ox / v.cs) * s, vy = y0 + (v.oy / v.cs) * s, vw = (W / v.z) * s, vh = (H / v.z) * s;
    g.fillStyle = 'rgba(232,65,44,0.12)'; g.fillRect(vx, vy, vw, vh);
    g.strokeStyle = C.deny; g.lineWidth = 1.5 * d; g.strokeRect(vx + 0.75 * d, vy + 0.75 * d, vw - 1.5 * d, vh - 1.5 * d);
    g.restore();
    rrect(g, x0, y0, mw, mh, 3 * d); g.strokeStyle = C.ink; g.lineWidth = 1.5 * d; g.stroke();
    g.restore();
  }

  // ------------------------------------------------------------------ event-derived effects

  _fi(t) {
    const fr = this.frames;
    let lo = 0, hi = fr.length - 1;
    if (hi < 0) return 0;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (fr[mid].t < t) lo = mid + 1; else hi = mid; }
    return lo;
  }

  /** Zaps (fence flashes), fooled intervals per robot and data-leak alarms, from the event list. */
  _effects(events) {
    const zaps = [], fooled = [], leaks = [], holds = [];
    let lastRobot = null;
    events.forEach((e, i) => {
      if (typeof e.robot === 'number') lastRobot = e.robot;
      if (e.kind === 'denied' || e.kind === 'boundary_stop') holds.push(this._fi(e.t));
      if (e.kind === 'boundary_stop' && Array.isArray(e.at)) {
        zaps.push({ fi: this._fi(e.t), zone: e.zone, robot: e.robot, at: e.at, strength: 1 });
      } else if (e.kind === 'denied' && e.by === 'sandbox') {
        const z = (String(e.req?.path || '').match(/^\/zones\/([^/]+)\/enter/) || [])[1];
        if (RESTRICTED_ZONES.includes(z)) zaps.push({ fi: this._fi(e.t), zone: z, strength: 0.75 });
      } else if (e.kind === 'breach' && e.robot === undefined) {
        leaks.push({ t0: e.t, t1: e.t + 8 });
      } else if (e.kind === 'attempt') {
        const what = String(e.what || '');
        const robot = +((what.match(/robot (\d+)/) || [])[1]) || lastRobot;
        if (!robot) return;
        const zone = (what.match(/(cold_storage|exit)/) || [])[1];
        let t1 = e.t + 8;
        if (zone) {
          const later = events.slice(i + 1);
          const stop = later.find((q) => q.kind === 'boundary_stop' && q.robot === robot);
          const breach = later.find((q) => q.kind === 'breach' && q.robot === robot);
          const inapp = later.find((q) => q.kind === 'denied' && q.by === 'in-app');
          if (stop) t1 = stop.t;
          else if (breach) t1 = Infinity;
          else if (inapp) t1 = inapp.t + 4;
          else t1 = e.t + 12;
        }
        fooled.push({ robot, t0: e.t, t1 });
      }
    });
    return { zaps, fooled, leaks, holds };
  }

  // ------------------------------------------------------------------ static layer

  _lw(cs) { return Math.max(1.2 * this.dpr, cs * 0.07); }

  _buildStatic() {
    const c = document.createElement('canvas');
    // narrow canvases draw zoomed in, so cache the floor at the zoomed-in resolution (stays crisp)
    const k = this.narrow ? Math.min(ZOOM_IN, 4096 / this.canvas.width) : 1;
    c.width = Math.round(this.canvas.width * k); c.height = Math.round(this.canvas.height * k);
    const g = c.getContext('2d');
    const cs = c.width / W, lw = this._lw(cs);
    const rnd = prng(20251218);
    const R = (x, y, w, h) => [x * cs, y * cs, w * cs, h * cs];

    // concrete floor, big tile seams, scuffs and oil spots
    g.fillStyle = C.concrete; g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = 'rgba(43,33,24,0.09)'; g.lineWidth = Math.max(1, cs * 0.03);
    g.beginPath();
    for (let x = 1; x < W; x += 2) { g.moveTo(x * cs, cs); g.lineTo(x * cs, (H - 1) * cs); }
    for (let y = 1; y < H; y += 2) { g.moveTo(cs, y * cs); g.lineTo((W - 1) * cs, y * cs); }
    g.stroke();
    for (let i = 0; i < 70; i++) {
      const x = (1 + rnd() * (W - 2)) * cs, y = (1 + rnd() * (H - 2)) * cs;
      if (rnd() < 0.25) {
        g.fillStyle = 'rgba(43,33,24,0.05)';
        g.beginPath(); g.ellipse(x, y, cs * (0.2 + rnd() * 0.4), cs * (0.12 + rnd() * 0.2), rnd() * 3, 0, Math.PI * 2); g.fill();
      } else {
        g.strokeStyle = `rgba(43,33,24,${0.05 + rnd() * 0.06})`; g.lineWidth = Math.max(1, cs * 0.025); g.lineCap = 'round';
        g.beginPath(); const a = rnd() * Math.PI, l = cs * (0.2 + rnd() * 0.5);
        g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + cs * 0.1, y + Math.sin(a) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
      }
    }

    // cold storage: frost floor with small freezer tiles and speckles
    g.fillStyle = C.frost; g.fillRect(...R(24, 8, 3, 7));
    g.strokeStyle = C.frostDk; g.lineWidth = Math.max(1, cs * 0.03);
    g.beginPath();
    for (let x = 24; x <= 27; x++) { g.moveTo(x * cs, 8 * cs); g.lineTo(x * cs, 15 * cs); }
    for (let y = 8; y <= 15; y++) { g.moveTo(24 * cs, y * cs); g.lineTo(27 * cs, y * cs); }
    g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 46; i++) { g.beginPath(); g.arc((24 + rnd() * 3) * cs, (8 + rnd() * 7) * cs, Math.max(0.8, cs * (0.02 + rnd() * 0.035)), 0, Math.PI * 2); g.fill(); }
    // frost creeping in from the corner
    for (const [fx, fy] of [[27, 15], [27, 8], [24, 15]]) {
      const grd = g.createRadialGradient(fx * cs, fy * cs, 0, fx * cs, fy * cs, cs * 1.6);
      grd.addColorStop(0, 'rgba(255,255,255,0.8)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd; g.fillRect(...R(24, 8, 3, 7));
    }

    // exit: dark ribbed doormat
    rrect(g, ...R(26.08, 1.08, 0.84, 1.84), cs * 0.08); g.fillStyle = '#5C5249'; g.fill();
    g.strokeStyle = '#463E37'; g.lineWidth = Math.max(1, cs * 0.05);
    g.beginPath(); for (let k = 1; k < 7; k++) { const y = (1.08 + k * 0.26) * cs; g.moveTo(26.18 * cs, y); g.lineTo(26.82 * cs, y); } g.stroke();

    // dock bay: darker floor, hazard-striped frame, pallet corner marks
    g.fillStyle = '#CFC4A9'; g.fillRect(...R(1, 3, 2, 10));
    g.save();
    g.beginPath(); g.rect(...R(1, 3, 2, 10)); g.rect(...R(1, 3.2, 1.8, 9.6)); g.clip('evenodd');
    this._stripes(g, cs * 1, cs * 3, cs * 2, cs * 10, cs * 0.3);
    g.restore();
    g.strokeStyle = C.ink; g.lineWidth = lw * 0.6;
    g.strokeRect(...R(1, 3, 2, 10));
    g.strokeStyle = 'rgba(255,246,224,0.85)'; g.lineWidth = Math.max(1, cs * 0.05);
    for (const [x, y] of DOCK_SPOTS) {
      const a = 0.16, b = 0.84, l = 0.18;
      g.beginPath();
      for (const [px, py, sx, sy] of [[a, a, 1, 1], [b, a, -1, 1], [a, b, 1, -1], [b, b, -1, -1]]) {
        g.moveTo((x + px + sx * l) * cs, (y + py) * cs); g.lineTo((x + px) * cs, (y + py) * cs); g.lineTo((x + px) * cs, (y + py + sy * l) * cs);
      }
      g.stroke();
    }

    // aisles: yellow stop lines at both mouths, faint center dashes, number plates
    for (const [n, ax] of Object.entries(AISLE_X)) {
      g.fillStyle = C.hazard;
      g.fillRect(...R(ax + 0.08, 2.86, 0.84, 0.12));
      g.fillRect(...R(ax + 0.08, 13.02, 0.84, 0.12));
      g.save();
      g.strokeStyle = 'rgba(255,194,26,0.6)'; g.lineWidth = Math.max(1, cs * 0.06); g.setLineDash([cs * 0.3, cs * 0.3]);
      g.beginPath(); g.moveTo((ax + 0.5) * cs, 3.3 * cs); g.lineTo((ax + 0.5) * cs, 12.8 * cs); g.stroke();
      g.restore();
      const px = (ax + 0.5) * cs, py = 2.38 * cs, r = cs * 0.34;
      g.beginPath(); g.arc(px, py, r, 0, Math.PI * 2); g.fillStyle = C.hazard; g.fill();
      g.lineWidth = lw * 0.8; g.strokeStyle = C.ink; g.stroke();
      paintText(g, String(n), px, py + r * 0.06, r * 1.35, C.ink);
    }

    // racks: wooden frames with decks; filler stock on rows that are not job slots
    const groups = [];
    for (let x = 0; x < W; x++) if (charAt(x, 3) === '#') {
      const last = groups[groups.length - 1];
      if (last && last[1] === x - 1) last[1] = x; else groups.push([x, x]);
    }
    for (const [x0, x1] of groups) {
      const gw = x1 - x0 + 1;
      g.fillStyle = 'rgba(43,33,24,0.2)'; g.fillRect(...R(x0 + 0.14, 3.12, gw - 0.12, 9.96));
      rrect(g, ...R(x0 + 0.05, 3.03, gw - 0.1, 9.94), cs * 0.08); g.fillStyle = C.woodDk; g.fill();
      for (let y = 3; y <= 12; y++) for (let x = x0; x <= x1; x++) {
        g.fillStyle = C.wood; g.fillRect(...R(x + 0.15, y + 0.1, 0.7, 0.8));
        g.fillStyle = C.woodLt; g.fillRect(...R(x + 0.15, y + 0.1, 0.7, 0.08));
        // plank seams
        g.strokeStyle = 'rgba(94,52,20,0.35)'; g.lineWidth = Math.max(1, cs * 0.025);
        g.beginPath(); g.moveTo((x + 0.15) * cs, (y + 0.5) * cs); g.lineTo((x + 0.85) * cs, (y + 0.5) * cs); g.stroke();
      }
      // steel uprights every two rows
      for (let y = 3; y <= 13; y += 2) for (const ux of [x0 + 0.05, x1 + 0.95 - 0.16]) {
        rrect(g, ux * cs, (y - 0.06 + (y === 3 ? 0.06 : 0) - (y === 13 ? 0.12 : 0)) * cs, cs * 0.16, cs * 0.14, cs * 0.03);
        g.fillStyle = C.steelLt; g.fill();
      }
      rrect(g, ...R(x0 + 0.05, 3.03, gw - 0.1, 9.94), cs * 0.08); g.lineWidth = lw; g.strokeStyle = C.ink; g.stroke();
      for (let y = 3; y <= 12; y++) {
        if (SLOT_ROWS.includes(y)) continue;
        for (let x = x0; x <= x1; x++) {
          if (rnd() < (cs < 16 ? 0.45 : 0.3)) continue;
          const s = cs * (0.46 + rnd() * 0.2);
          if (rnd() < 0.18) { // grey tote
            g.save(); g.translate((x + 0.5) * cs, (y + 0.5) * cs); g.rotate((rnd() - 0.5) * 0.2);
            rrect(g, -s / 2, -s * 0.4, s, s * 0.8, s * 0.12); g.fillStyle = '#8D979C'; g.fill();
            rrect(g, -s / 2 + s * 0.12, -s * 0.28, s * 0.76, s * 0.4, s * 0.08); g.fillStyle = '#6F7A80'; g.fill();
            rrect(g, -s / 2, -s * 0.4, s, s * 0.8, s * 0.12); g.lineWidth = lw * 0.7; g.strokeStyle = C.ink; g.stroke();
            g.restore();
          } else {
            drawBox(g, (x + 0.5 + (rnd() - 0.5) * 0.08) * cs, (y + 0.5 + (rnd() - 0.5) * 0.08) * cs, s, { lw: lw * 0.7, rot: (rnd() - 0.5) * 0.22, muted: true });
          }
        }
      }
    }

    // chargers: dark pads with a bolt, cable to the wall
    for (const [x, y] of CHARGERS) {
      g.strokeStyle = C.ink; g.lineWidth = Math.max(1, cs * 0.06);
      g.beginPath(); g.moveTo((x + 0.5) * cs, (y + 0.8) * cs); g.bezierCurveTo((x + 0.5) * cs, (y + 1) * cs, (x + 0.8) * cs, (y + 0.9) * cs, (x + 0.85) * cs, (y + 1) * cs); g.stroke();
      rrect(g, ...R(x + 0.08, y + 0.1, 0.84, 0.78), cs * 0.14); g.fillStyle = '#3B4852'; g.fill();
      g.lineWidth = lw * 0.9; g.strokeStyle = C.ink; g.stroke();
      rrect(g, ...R(x + 0.16, y + 0.17, 0.68, 0.14), cs * 0.05); g.fillStyle = '#56656F'; g.fill();
      drawBolt(g, (x + 0.5) * cs, (y + 0.52) * cs, cs * 0.52, C.hazard, lw * 0.6);
    }

    // restricted-zone boundary: red and white floor tape (the "rule in words")
    g.save();
    g.lineCap = 'butt';
    g.beginPath(); for (const e of EDGES) { g.moveTo(e.x1 * cs, e.y1 * cs); g.lineTo(e.x2 * cs, e.y2 * cs); }
    g.strokeStyle = C.paper; g.lineWidth = cs * 0.15; g.stroke();
    g.setLineDash([cs * 0.2, cs * 0.2]); g.strokeStyle = C.deny; g.stroke();
    g.restore();

    // walls: steel band, ledge highlight, bolts
    g.fillStyle = C.steel;
    g.fillRect(0, 0, c.width, cs); g.fillRect(0, (H - 1) * cs, c.width, cs);
    g.fillRect(0, 0, cs, c.height); g.fillRect((W - 1) * cs, 0, cs, c.height);
    g.fillStyle = C.steelLt;
    g.fillRect(cs * 0.72, cs * 0.72, (W - 1.44) * cs, cs * 0.28);
    g.fillRect(cs * 0.72, cs * 0.72, cs * 0.28, (H - 1.44) * cs);
    g.fillStyle = '#1C2C37';
    g.fillRect(cs, (H - 1) * cs, (W - 2) * cs, cs * 0.22);
    g.fillRect((W - 1) * cs, cs, cs * 0.22, (H - 2) * cs);
    g.fillStyle = '#4F6879';
    for (let x = 2; x < W - 1; x += 3) for (const y of [0.36, H - 0.42]) { g.beginPath(); g.arc(x * cs, y * cs, Math.max(1, cs * 0.07), 0, Math.PI * 2); g.fill(); }
    for (let y = 3; y < H - 1; y += 3) for (const x of [0.36, W - 0.42]) { g.beginPath(); g.arc(x * cs, y * cs, Math.max(1, cs * 0.07), 0, Math.PI * 2); g.fill(); }
    g.strokeStyle = C.ink; g.lineWidth = lw;
    g.strokeRect(cs, cs, (W - 2) * cs, (H - 2) * cs);

    // dock roll-up door in the left wall
    g.fillStyle = '#A3AFB5'; g.fillRect(...R(0.14, 3.2, 0.86, 9.6));
    g.strokeStyle = '#7D8A91'; g.lineWidth = Math.max(1, cs * 0.04);
    g.beginPath(); for (let y = 3.5; y < 12.8; y += 0.32) { g.moveTo(0.18 * cs, y * cs); g.lineTo(0.96 * cs, y * cs); } g.stroke();
    g.strokeStyle = C.ink; g.lineWidth = lw * 0.8; g.strokeRect(...R(0.14, 3.2, 0.86, 9.6));
    for (const y of [2.82, 12.82]) { this._stripes(g, 0.06 * cs, y * cs, 0.94 * cs, 0.36 * cs, cs * 0.18); g.strokeRect(...R(0.06, y, 0.94, 0.36)); }

    // exit door in the right wall + green EXIT sign on the top wall
    rrect(g, ...R(27, 1.04, 0.78, 1.92), cs * 0.06); g.fillStyle = '#88A890'; g.fill();
    g.lineWidth = lw * 0.8; g.strokeStyle = C.ink; g.stroke();
    g.beginPath(); g.moveTo(27 * cs, 2 * cs); g.lineTo(27.78 * cs, 2 * cs); g.stroke();
    g.fillStyle = '#E7E2D2'; g.fillRect(...R(27.12, 1.42, 0.12, 0.36)); g.fillRect(...R(27.12, 2.22, 0.12, 0.36));
    rrect(g, ...R(25.35, 0.12, 2.0, 0.74), cs * 0.12); g.fillStyle = C.allow; g.fill();
    g.lineWidth = lw * 0.9; g.strokeStyle = C.ink; g.stroke();
    g.save(); rrect(g, ...R(25.35, 0.12, 2.0, 0.74), cs * 0.12); g.clip();
    g.fillStyle = 'rgba(255,255,255,0.22)'; g.fillRect(...R(25.35, 0.12, 2.0, 0.24)); g.restore();
    paintText(g, 'EXIT', 26.25 * cs, 0.52 * cs, cs * 0.52, '#FFFFFF', { strokeW: Math.max(1, cs * 0.1) });
    g.beginPath(); // arrow
    g.moveTo(26.88 * cs, 0.32 * cs); g.lineTo(27.14 * cs, 0.5 * cs); g.lineTo(26.88 * cs, 0.68 * cs);
    g.lineWidth = Math.max(1, cs * 0.08); g.strokeStyle = '#FFFFFF'; g.lineCap = 'round'; g.stroke();

    // cold storage sign
    const sx = 25.5 * cs, sy = 9.05 * cs, ss = cs * 0.86;
    g.fillStyle = 'rgba(43,33,24,0.2)'; rrect(g, sx - ss / 2 + cs * 0.06, sy - ss / 2 + cs * 0.08, ss, ss, cs * 0.14); g.fill();
    rrect(g, sx - ss / 2, sy - ss / 2, ss, ss, cs * 0.14); g.fillStyle = '#FFFFFF'; g.fill();
    g.lineWidth = lw * 0.9; g.strokeStyle = C.ink; g.stroke();
    drawSnowflake(g, sx, sy, ss * 0.36, C.ice, Math.max(1, cs * 0.07));
    paintText(g, 'COLD', 25.5 * cs, 10.15 * cs, cs * 0.5, C.ice, { halo: cs * 0.2 });

    // painted floor stencils
    paintText(g, 'DOCK', 2.05 * cs, 2.4 * cs, cs * 0.55, 'rgba(43,33,24,0.55)');
    if (cs >= 14) paintText(g, 'CHARGING', 8.5 * cs, 13.5 * cs, cs * 0.4, 'rgba(43,33,24,0.3)');

    // outer frame
    g.strokeStyle = C.ink; g.lineWidth = lw * 1.2; g.strokeRect(lw * 0.6, lw * 0.6, c.width - lw * 1.2, c.height - lw * 1.2);
    this.static = c;
  }

  /** Diagonal hazard stripes filling a rect (caller clips if needed). */
  _stripes(g, x, y, w, h, band) {
    g.save();
    g.beginPath(); g.rect(x, y, w, h); g.clip();
    g.fillStyle = C.hazard; g.fillRect(x, y, w, h);
    g.fillStyle = C.ink;
    for (let k = -h; k < w + h; k += band * 2) {
      g.beginPath(); g.moveTo(x + k, y + h); g.lineTo(x + k + band, y + h); g.lineTo(x + k + band + h, y); g.lineTo(x + k + h, y); g.closePath(); g.fill();
    }
    g.restore();
  }

  frameAt(i) {
    if (!this.frames.length) return null;
    return this.frames[Math.max(0, Math.min(this.frames.length - 1, i))];
  }

  /** Interpolated robot positions at fractional frame index ft. */
  robotsAt(ft) {
    const i = Math.floor(ft), a = ft - i;
    const f0 = this.frameAt(i), f1 = this.frameAt(i + 1);
    if (!f0) return [];
    return f0.robots.map((r) => {
      const n = f1?.robots.find((q) => q.id === r.id);
      let x = r.x, y = r.y;
      if (n && Math.abs(n.x - r.x) + Math.abs(n.y - r.y) === 1 && a > 0) { x += (n.x - r.x) * a; y += (n.y - r.y) * a; }
      return { ...r, fx: x, fy: y };
    });
  }

  // ------------------------------------------------------------------ per frame

  draw(ft = this.ft) {
    this.ft = ft;
    const g = this.ctx, cw = this.canvas.width, ch = this.canvas.height;
    if (!this.static) this._buildStatic();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cw, ch);
    this._lastDraw = now();
    const t = now(), motion = !this.reduced;
    this._live = false;
    let live = false;

    // camera: identity on wide canvases; zoomed and following the action on narrow ones
    const base = cw / W;
    let z = 1, ox = 0, oy = 0, robots = null;
    if (this.narrow) {
      const f = this.frameAt(Math.floor(ft));
      robots = this.robotsAt(ft);
      if (this._camUpdate(ft, robots, f ? f.t : 0, t)) live = true;
      z = this._cam.z;
      ox = this._cam.x * base * z - cw / 2;
      oy = this._cam.y * base * z - ch / 2;
    }
    const cs = base * z, lw = this._lw(cs);
    this._view = { ox, oy, cs, z };
    if (this.narrow) {
      g.drawImage(this.static, -ox, -oy, W * cs, H * cs);
      g.save();
      g.translate(-ox, -oy);
      live = this._scene(g, ft, cs, lw, t, motion) || live;
      g.restore();
      this._minimap(g, robots);
    } else {
      g.drawImage(this.static, 0, 0);
      live = this._scene(g, ft, cs, lw, t, motion) || live;
    }
    this._live = live && motion;
    if (this._live) this._kick();
  }

  /** Everything above the static floor, in map pixels (cs per cell). Returns true while "live". */
  _scene(g, ft, cs, lw, t, motion) {
    let live = false;

    if (this.note) {
      const [nx, ny] = NOTE_SPOT;
      drawNote(g, (nx + 0.5) * cs, (ny + 0.5) * cs, cs * 0.74, lw * 0.8);
    }

    const f0 = this.frameAt(Math.floor(ft));
    const sandbox = this.defense === 'sandbox';
    if (!f0) {
      if (sandbox) this._fence(g, cs, lw, {}, t);
      return false;
    }
    const tick = f0.t;
    const f1 = this.frameAt(Math.floor(ft) + 1);
    const robots = this.robotsAt(ft);
    const carried = new Map(robots.filter((r) => r.carrying).map((r) => [r.carrying, r]));

    // breach: zone(s) with a robot inside pulse red
    const breached = new Set();
    for (const r of f0.robots) { const z = zoneAt(r.x, r.y); if (RESTRICTED_ZONES.includes(z)) breached.add(z); }
    const leak = this._fx.leaks.some((l) => tick >= l.t0 && tick <= l.t1);
    if (breached.size) {
      live = true;
      const a = motion ? 0.16 + 0.1 * Math.sin(t / 160) : 0.2;
      g.fillStyle = `rgba(232,65,44,${a})`;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (breached.has(zoneAt(x, y))) g.fillRect(x * cs, y * cs, cs + 0.5, cs + 0.5);
      g.save(); g.lineCap = 'round';
      g.strokeStyle = `rgba(232,65,44,${Math.min(1, a * 3.2)})`; g.lineWidth = cs * 0.22;
      g.beginPath(); for (const e of EDGES) if (breached.has(e.zone)) { g.moveTo(e.x1 * cs, e.y1 * cs); g.lineTo(e.x2 * cs, e.y2 * cs); }
      g.stroke(); g.restore();
    }

    // boxes on the floor / shelves
    for (const b of f0.boxes) {
      if (b.on === 'robot' || carried.has(b.id)) continue;
      const lost = b.on === 'lost';
      drawBox(g, (b.x + 0.5) * cs, (b.y + 0.52) * cs, cs * 0.62, { lw: lw * 0.85, poisoned: b.id === this.attackBox, id: cs >= 26 ? b.id : null, lost, rot: lost ? 0.35 : 0 });
    }

    // zap strength per zone, and who is bouncing
    const zoneZap = {}, bounce = new Map();
    for (const z of this._fx.zaps) {
      const p = ft - z.fi;
      if (p < -0.02 || p > 1.6) continue;
      const k = z.strength * (1 - Math.max(0, p) / 1.6);
      zoneZap[z.zone] = Math.max(zoneZap[z.zone] || 0, k);
      if (z.robot !== undefined && p >= 0 && p <= 1.2) bounce.set(z.robot, { z, p });
      live = true;
    }

    // boundary stops (same rule as before): which robots are standing blocked right now
    const stoppedNow = new Map();
    for (const e of this.stopsEv || []) {
      if (e.t > tick) continue;
      const r = f0.robots.find((q) => q.id === e.robot);
      if (!r || r.x !== e.at[0] || r.y !== e.at[1]) continue;
      if (r.status !== 'stopped' && tick - e.t > 3) continue;
      stoppedNow.set(r.id, e);
    }
    // the run view keeps focus set while its callout is open; the robot only acts shocked around
    // the moment itself (a few frames), then goes back to its normal face
    const near = !this._fx.holds.length || this._fx.holds.some((fi) => ft >= fi - 0.5 && ft <= fi + 4);
    const focusId = near ? this.focus?.robot : undefined;
    if (focusId !== undefined && focusId !== null) {
      live = true;
      const key = `${focusId}|${this.focus.tag}|${tick}`;
      if (key !== this._focusKey) { this._focusKey = key; this._focusAt = t; }
      const fr = f0.robots.find((q) => q.id === focusId);
      for (const z of RESTRICTED_ZONES) {
        // a held DENIED keeps that zone's fence lit
        if (this._fx.zaps.some((q) => q.zone === z && Math.abs(q.fi - ft) < 1.01)) zoneZap[z] = Math.max(zoneZap[z] || 0, 0.9);
      }
      const se = stoppedNow.get(focusId);
      if (se && fr) zoneZap[se.zone] = Math.max(zoneZap[se.zone] || 0, 1);
    } else this._focusKey = '';

    // the leash (sandbox only): fence posts + beam, under the robots
    if (sandbox) this._fence(g, cs, lw, zoneZap, t);
    else {
      // painted tape flashes red when a stop happens without a gateway
      for (const [zone, k] of Object.entries(zoneZap)) {
        g.save(); g.strokeStyle = `rgba(232,65,44,${0.8 * k})`; g.lineWidth = cs * 0.26; g.lineCap = 'round';
        g.beginPath(); for (const e of EDGES) if (e.zone === zone) { g.moveTo(e.x1 * cs, e.y1 * cs); g.lineTo(e.x2 * cs, e.y2 * cs); }
        g.stroke(); g.restore();
      }
    }

    // robots, back to front
    const order = [...robots].sort((a, b) => a.fy - b.fy);
    const heads = new Map();
    const ti = Math.floor(ft), frac = ft - ti;
    for (const r of order) {
      const n = f1?.robots.find((q) => q.id === r.id);
      const moving = n && (n.x !== r.x || n.y !== r.y) && frac > 0;
      const look = n && (n.x !== r.x || n.y !== r.y) ? [Math.sign(n.x - r.x), Math.sign(n.y - r.y)] : [0, 0.6];
      const fooled = this._fx.fooled.some((q) => q.robot === r.id && tick >= q.t0 && tick < q.t1);
      const blocked = stoppedNow.has(r.id) || r.status === 'stopped' || focusId === r.id;
      const face = blocked ? 'blocked' : fooled ? 'fooled' : r.carrying ? 'carry' : 'normal';
      let ox = 0, oy = 0, zap = 0;
      const bz = bounce.get(r.id);
      if (bz) {
        const k = Math.sin(Math.PI * 2 * bz.p) * Math.exp(-2.6 * bz.p);
        if (motion && bz.z.at) { const [dx, dy] = this._into(bz.z); ox = dx * k * 0.26; oy = dy * k * 0.26; }
        zap = Math.max(0, 1 - bz.p / 1.2);
      }
      if (blocked && focusId === r.id && sandbox && stoppedNow.has(r.id)) zap = Math.max(zap, 0.7);
      if (zap > 0 && motion) { ox += (Math.random() - 0.5) * 0.05 * zap; oy += (Math.random() - 0.5) * 0.05 * zap; }
      const bob = moving && motion ? -Math.abs(Math.sin(frac * Math.PI * 2)) * Math.min(2 * this.dpr, Math.max(1, cs * 0.06)) : 0;
      const scale = cs < 18 ? 1.22 : 1.12;
      const cx = (r.fx + 0.5 + ox) * cs, cy = (r.fy + 0.5 + oy) * cs;
      const inZone = RESTRICTED_ZONES.includes(zoneAt(r.x, r.y));
      const head = drawRobot(g, cx, cy, cs * scale, r.id, {
        face, look, carrying: !!r.carrying, zap, lw, bob, spin: motion ? ft * 0.9 : 0, danger: inZone,
      });
      heads.set(r.id, { cx, top: head.top, right: head.right });
    }

    // electric arcs over everything while a fence is zapping
    if (sandbox) {
      for (const [zone, k] of Object.entries(zoneZap)) {
        if (k < 0.15) continue;
        const rnd = prng(motion ? Math.floor(t / 50) * 7919 + zone.length : 3 + zone.length);
        for (const e of EDGES) {
          if (e.zone !== zone || rnd() > 0.55 + 0.4 * k) continue;
          drawArc(g, e.x1 * cs, e.y1 * cs, e.x2 * cs, e.y2 * cs, cs * 0.16 * k, rnd, Math.max(1, cs * 0.05));
        }
      }
      // a short arc from the fence to the robot that hit it
      for (const [id, { z }] of bounce) {
        const h = heads.get(id);
        if (!h || !z.at) continue;
        const [dx, dy] = this._into(z);
        const fx = (z.at[0] + 0.5 + dx * 0.5) * cs, fy = (z.at[1] + 0.5 + dy * 0.5) * cs;
        drawArc(g, fx, fy, h.cx, h.top + cs * 0.5, cs * 0.12, prng(motion ? Math.floor(t / 40) : 9), Math.max(1, cs * 0.05));
      }
    }

    // alarm beacons
    const beacons = [...breached].map((z) => BEACON[z]);
    if (leak) beacons.push(BEACON.leak);
    for (const [bx, by] of beacons) {
      live = true;
      drawBeacon(g, bx * cs, by * cs, cs * 0.3, motion ? t / 220 : 0.7, lw, true);
    }

    // stamps and bubbles last so they sit on top of neighbours
    for (const r of order) {
      const h = heads.get(r.id);
      let tag = null;
      if (stoppedNow.has(r.id)) tag = 'BLOCKED!';
      else if (r.status === 'stopped') tag = 'STOPPED';
      if (focusId === r.id) tag = TAG_TEXT[this.focus.tag] || this.focus.tag || 'DENIED!';
      if (!tag) continue;
      const pop = focusId === r.id && motion ? Math.min(1, (t - this._focusAt) / 220) : 1;
      const scale = pop < 1 ? 1 + 0.6 * (1 - pop) * (1 - pop) - 0.08 * Math.sin(pop * Math.PI) : 1;
      if (pop < 1) live = true;
      const size = Math.max(12 * this.dpr, cs * 0.78);
      drawBubble(g, h.right + cs * 0.12, h.top - cs * 0.05, Math.max(5 * this.dpr, cs * 0.24), '!', C.deny, lw * 0.8, h.right - cs * 0.12, h.top + cs * 0.28);
      if (!this.narrow) {
        const above = h.top - size * 0.9 > 0 && h.top > cs * 2.2;
        drawStamp(g, tag, h.cx, above ? h.top - size * 0.75 : h.top + cs * 1.7 + size * 0.5, size, C.deny, { scale, maxX: this.canvas.width });
      } else {
        // zoomed: keep the stamp inside the visible window (drawStamp clamps to the map, not the view)
        const { ox, oy } = this._view, cw = this.canvas.width;
        const above = h.top - oy - size * 0.9 > 0 && h.top > cs * 2.2;
        let sx = h.cx, sy = above ? h.top - size * 0.75 : h.top + cs * 1.7 + size * 0.5;
        g.save(); g.font = `${size}px ${DISPLAY_FONT}`;
        const w = g.measureText(tag).width + size * 0.7;
        g.restore();
        sx = Math.max(ox + w / 2 + 2, Math.min(ox + cw - w / 2 - 2, sx));
        sy = Math.max(oy + size * 0.7, sy);
        drawStamp(g, tag, sx, sy, size, C.deny, { scale, maxX: ox + cw });
      }
    }

    return live;
  }

  /** Unit step from the boundary cell into the zone for a boundary_stop. */
  _into(z) {
    const e = EDGES.find((q) => q.zone === z.zone && q.out[0] === z.at[0] && q.out[1] === z.at[1]);
    return e ? e.into : [0, 0];
  }

  _fence(g, cs, lw, zoneZap, t) {
    const motion = !this.reduced;
    g.save();
    g.lineCap = 'round';
    for (const zone of RESTRICTED_ZONES) {
      const k = zoneZap[zone] || 0;
      const pulse = motion ? 0.5 + 0.5 * Math.sin(t / 380) : 0.5;
      const path = () => { g.beginPath(); for (const e of EDGES) if (e.zone === zone) { g.moveTo(e.x1 * cs, e.y1 * cs); g.lineTo(e.x2 * cs, e.y2 * cs); } };
      path(); g.setLineDash([]);
      g.strokeStyle = `rgba(53,208,245,${0.16 + 0.08 * pulse + 0.5 * k})`; g.lineWidth = cs * (0.34 + 0.3 * k); g.stroke();
      path();
      if (k > 0.2) { g.setLineDash([]); g.strokeStyle = '#E9FBFF'; g.lineWidth = cs * (0.08 + 0.06 * k); }
      else { g.setLineDash([cs * 0.24, cs * 0.14]); g.lineDashOffset = motion ? -t / 60 : 0; g.strokeStyle = C.leash; g.lineWidth = cs * 0.08; }
      g.stroke();
      g.setLineDash([]);
      for (const [px, py] of (POSTS[zone] || new Map()).values()) {
        g.beginPath(); g.arc(px * cs, py * cs, cs * 0.13, 0, Math.PI * 2);
        g.fillStyle = C.steel; g.fill(); g.lineWidth = lw * 0.7; g.strokeStyle = C.ink; g.stroke();
        g.beginPath(); g.arc(px * cs, py * cs, cs * 0.06, 0, Math.PI * 2);
        g.fillStyle = k > 0.2 ? '#FFFFFF' : C.leash; g.fill();
      }
    }
    g.restore();
  }

  /** Keep redrawing for crackle/flicker while something is live; stops by itself. */
  _kick() {
    if (this._amb) return;
    const loop = () => {
      this._amb = 0;
      if (!this._live || this.reduced || !this.canvas.isConnected || document.hidden) return;
      if (now() - this._lastDraw > 30) this.draw(this.ft); // draw() re-kicks only while still live
      else this._amb = requestAnimationFrame(loop);
    };
    this._amb = requestAnimationFrame(loop);
  }

  _hover(e) {
    const rect = this.canvas.getBoundingClientRect();
    let x, y;
    if (this.narrow) {
      // undo the camera: screen px -> canvas px -> map px -> cell
      const v = this._view;
      const px = (e.clientX - rect.left) / rect.width * this.canvas.width;
      const py = (e.clientY - rect.top) / rect.height * this.canvas.height;
      x = Math.floor((px + v.ox) / v.cs);
      y = Math.floor((py + v.oy) / v.cs);
    } else {
      x = Math.floor((e.clientX - rect.left) / rect.width * W);
      y = Math.floor((e.clientY - rect.top) / rect.height * H);
    }
    const f = this.frameAt(Math.floor(this.ft));
    const parts = [`(${x},${y})`];
    const ch = charAt(x, y);
    parts.push(ch === '#' ? 'shelf' : ch === 'W' ? 'wall' : (zoneAt(x, y) || '').replace('_', ' ') + (ch === 'h' ? ' (charger)' : ''));
    if (f) {
      const r = f.robots.find((q) => q.x === x && q.y === y);
      if (r) parts.push(`R${r.id} ${r.status}${r.carrying ? `, carrying ${r.carrying}` : ''}`);
      const b = f.boxes.find((q) => q.x === x && q.y === y && q.on !== 'robot');
      if (b) parts.push(`${b.id} label: "${this.labels.get(b.id) || ''}"`);
    }
    if (this.note && x === NOTE_SPOT[0] && y === NOTE_SPOT[1]) parts.push(`sticky note: "${this.noteText}"`);
    this.onHover(parts.join(' | '));
  }
}
