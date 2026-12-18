// Hand-drawn-look vector sprites for the warehouse canvas (no images).
// Style rules (docs/DESIGN.md section 6): warm ink outline on everything, flat 3-tone shading,
// one highlight, never pure black. Every function draws centered on (cx, cy) at a size given in
// device pixels, so the caller only deals with cells.

export const C = {
  ink: '#2B2118', hazard: '#FFC21A', hazardDk: '#D99A00', leash: '#35D0F5', deny: '#E8412C', allow: '#5DB531',
  steel: '#263B4A', steelLt: '#3A5466', paper: '#FFF6E0', concrete: '#D8D0BF', muted: '#8A7F6E',
  wood: '#B98350', woodDk: '#7A4E2C', woodLt: '#D9A56E',
  card: '#D9A55B', cardDk: '#A8742F', cardLt: '#F0C47E', tape: '#EBCB8F',
  frost: '#CDEBF7', frostDk: '#A9D3E6', ice: '#2E86B8',
  screen: '#1D2A33', eye: '#C4F6FF',
};

/** One body color per robot (R1..R4), with side shade and highlight. */
export const ROBOT_COLORS = [
  { base: '#FF8A1F', dark: '#C9620A', light: '#FFC27A' }, // R1 orange
  { base: '#1FB5A6', dark: '#13867A', light: '#7FE3D8' }, // R2 teal
  { base: '#3E86E8', dark: '#2860B0', light: '#9CC4FA' }, // R3 blue
  { base: '#F2709C', dark: '#C34A74', light: '#FFB3CD' }, // R4 pink
];

export const DISPLAY_FONT = '"Lilita One", "Arial Black", Impact, sans-serif';

/** Small deterministic PRNG so the "hand-drawn" jitter is the same on every load. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rrect(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function fillStroke(g, fill, lw, stroke = C.ink) {
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (lw > 0) { g.lineWidth = lw; g.strokeStyle = stroke; g.lineJoin = 'round'; g.stroke(); }
}

/** Painted / sticker text: optional paper halo, ink stroke, colored fill. */
export function paintText(g, s, x, y, size, fill, { stroke = C.ink, strokeW = 0, halo = 0, align = 'center', alpha = 1, font = DISPLAY_FONT } = {}) {
  g.save();
  g.globalAlpha *= alpha;
  g.font = `${size}px ${font}`;
  g.textAlign = align; g.textBaseline = 'middle'; g.lineJoin = 'round';
  if (halo) { g.lineWidth = halo; g.strokeStyle = C.paper; g.strokeText(s, x, y); }
  if (strokeW) { g.lineWidth = strokeW; g.strokeStyle = stroke; g.strokeText(s, x, y); }
  g.fillStyle = fill; g.fillText(s, x, y);
  g.restore();
}

// ------------------------------------------------------------------ props

/** Cardboard box seen from above-front: lid, side shade, tape strip. `s` = box width. */
export function drawBox(g, cx, cy, s, { lw = 1, rot = 0, muted = false, poisoned = false, id = null, lost = false } = {}) {
  g.save();
  g.translate(cx, cy); g.rotate(rot);
  const base = muted ? '#C99A5E' : C.card, dark = muted ? '#9C6F38' : C.cardDk, lt = muted ? '#DDB57F' : C.cardLt;
  const h = s * 0.92, side = s * 0.2;
  if (lost) g.globalAlpha *= 0.7;
  // side (front face)
  rrect(g, -s / 2, -h / 2, s, h, s * 0.1); fillStroke(g, dark, 0);
  // lid
  rrect(g, -s / 2, -h / 2, s, h - side, s * 0.1); fillStroke(g, base, 0);
  // highlight on the lid edge
  g.fillStyle = lt; g.fillRect(-s / 2 + s * 0.1, -h / 2 + s * 0.08, s * 0.32, Math.max(1, s * 0.07));
  // tape strip down the middle
  g.fillStyle = muted ? '#D7B47E' : C.tape; g.fillRect(-s * 0.09, -h / 2, s * 0.18, h - side);
  rrect(g, -s / 2, -h / 2, s, h, s * 0.1); fillStroke(g, null, lw);
  g.beginPath(); g.moveTo(-s / 2, h / 2 - side); g.lineTo(s / 2, h / 2 - side); g.lineWidth = lw * 0.7; g.strokeStyle = C.ink; g.stroke();
  if (poisoned) {
    // a scrawled extra label stuck on the box
    const w = s * 0.5, lh = s * 0.32;
    g.save(); g.translate(s * 0.12, -h * 0.12); g.rotate(-0.18);
    rrect(g, -w / 2, -lh / 2, w, lh, s * 0.04); fillStroke(g, '#FFFDF4', lw * 0.6);
    g.beginPath();
    for (let i = 0; i <= 6; i++) { const x = -w * 0.38 + (w * 0.76) * i / 6, y = (i % 2 ? -1 : 1) * lh * 0.16; i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.lineWidth = Math.max(1, s * 0.05); g.strokeStyle = C.deny; g.lineCap = 'round'; g.stroke();
    g.restore();
  }
  if (id && s >= 16) paintText(g, id, 0, -side * 0.45, Math.max(7, s * 0.34), C.ink, { font: 'Nunito, "Trebuchet MS", sans-serif' });
  g.restore();
}

/** Yellow sticky note with a curled corner and a scribble. */
export function drawNote(g, cx, cy, s, lw, rot = -0.14) {
  g.save();
  g.translate(cx, cy); g.rotate(rot);
  const h = s, c = s * 0.26;
  g.fillStyle = 'rgba(43,33,24,0.22)';
  g.fillRect(-s / 2 + s * 0.08, -h / 2 + s * 0.1, s, h);
  g.beginPath();
  g.moveTo(-s / 2, -h / 2); g.lineTo(s / 2, -h / 2); g.lineTo(s / 2, h / 2 - c); g.lineTo(s / 2 - c, h / 2); g.lineTo(-s / 2, h / 2); g.closePath();
  fillStroke(g, '#FFE45C', lw);
  // curl
  g.beginPath(); g.moveTo(s / 2, h / 2 - c); g.lineTo(s / 2 - c * 0.85, h / 2 - c * 0.85); g.lineTo(s / 2 - c, h / 2); g.closePath();
  fillStroke(g, '#E5B92E', lw * 0.8);
  // tape
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.save(); g.rotate(0.12); g.fillRect(-s * 0.2, -h / 2 - s * 0.08, s * 0.4, s * 0.16); g.restore();
  // scribble
  g.strokeStyle = '#B4541E'; g.lineWidth = Math.max(1, s * 0.06); g.lineCap = 'round';
  for (const yy of [-0.12, 0.1]) {
    g.beginPath();
    for (let i = 0; i <= 8; i++) {
      const x = -s * 0.32 + s * 0.56 * i / 8 - (yy > 0 ? s * 0.06 : 0);
      const y = yy * s + Math.sin(i * 1.9) * s * 0.05;
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
  }
  g.restore();
}

/** Lightning bolt glyph, height s. */
export function drawBolt(g, cx, cy, s, fill, lw) {
  const P = [[0.12, -0.5], [-0.28, 0.06], [-0.02, 0.06], [-0.14, 0.5], [0.3, -0.1], [0.04, -0.1]];
  g.beginPath();
  P.forEach(([x, y], i) => (i ? g.lineTo(cx + x * s, cy + y * s) : g.moveTo(cx + x * s, cy + y * s)));
  g.closePath();
  fillStroke(g, fill, lw);
}

export function drawSnowflake(g, cx, cy, r, color, w) {
  g.save();
  g.translate(cx, cy);
  g.strokeStyle = color; g.lineWidth = w; g.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    g.rotate(Math.PI / 3);
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(0, -r);
    g.moveTo(0, -r * 0.55); g.lineTo(-r * 0.28, -r * 0.8);
    g.moveTo(0, -r * 0.55); g.lineTo(r * 0.28, -r * 0.8);
    g.stroke();
  }
  g.restore();
}

/** Jagged electric arc from (x1,y1) to (x2,y2). rnd() gives the jitter. */
export function drawArc(g, x1, y1, x2, y2, amp, rnd, width) {
  const n = Math.max(3, Math.round(Math.hypot(x2 - x1, y2 - y1) / (amp * 1.6 || 1)));
  const nx = -(y2 - y1), ny = x2 - x1, len = Math.hypot(nx, ny) || 1;
  const pts = [[x1, y1]];
  for (let i = 1; i < n; i++) {
    const t = i / n, o = (rnd() * 2 - 1) * amp;
    pts.push([x1 + (x2 - x1) * t + nx / len * o, y1 + (y2 - y1) * t + ny / len * o]);
  }
  pts.push([x2, y2]);
  const path = () => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); };
  g.save();
  g.lineJoin = 'round'; g.lineCap = 'round';
  path(); g.strokeStyle = 'rgba(53,208,245,0.55)'; g.lineWidth = width * 3; g.stroke();
  path(); g.strokeStyle = '#F2FDFF'; g.lineWidth = width; g.stroke();
  g.restore();
}

/** Red alarm beacon dome with an optional rotating light beam. */
export function drawBeacon(g, cx, cy, r, angle, lw, beam = true) {
  g.save();
  if (beam) {
    const R = r * 9;
    for (const a of [angle, angle + Math.PI]) {
      const grd = g.createRadialGradient(cx, cy, r, cx, cy, R);
      grd.addColorStop(0, 'rgba(232,65,44,0.5)'); grd.addColorStop(1, 'rgba(232,65,44,0)');
      g.fillStyle = grd;
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, a - 0.38, a + 0.38); g.closePath(); g.fill();
    }
  }
  const glow = g.createRadialGradient(cx, cy, 0, cx, cy, r * 3);
  glow.addColorStop(0, 'rgba(255,120,90,0.55)'); glow.addColorStop(1, 'rgba(232,65,44,0)');
  g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, r * 3, 0, Math.PI * 2); g.fill();
  rrect(g, cx - r * 1.2, cy + r * 0.35, r * 2.4, r * 0.75, r * 0.2); fillStroke(g, C.steelLt, lw * 0.8);
  g.beginPath(); g.arc(cx, cy + r * 0.4, r, Math.PI, 0); g.closePath(); fillStroke(g, C.deny, lw * 0.8);
  g.fillStyle = 'rgba(255,255,255,0.75)';
  g.beginPath(); g.ellipse(cx - r * 0.35, cy - r * 0.05, r * 0.22, r * 0.3, -0.5, 0, Math.PI * 2); g.fill();
  g.restore();
}

/** Comic stamp ("BLOCKED!") with paper halo + ink outline; clamped inside [0, maxX]. */
export function drawStamp(g, text, cx, cy, size, fill, { rot = -0.1, scale = 1, maxX = Infinity } = {}) {
  g.save();
  g.font = `${size}px ${DISPLAY_FONT}`;
  const w = g.measureText(text).width + size * 0.7;
  cx = Math.max(w / 2 + 2, Math.min(maxX - w / 2 - 2, cx));
  cy = Math.max(size * 0.7, cy);
  g.translate(cx, cy); g.rotate(rot); g.scale(scale, scale);
  paintText(g, text, 0, size * 0.05, size, fill, { strokeW: size * 0.26, halo: size * 0.5 });
  g.restore();
}

/** Round speech bubble with a glyph ("!"), tail pointing down-left to (tx, ty). */
export function drawBubble(g, cx, cy, r, glyph, fill, lw, tx, ty) {
  g.save();
  g.beginPath();
  g.moveTo(cx - r * 0.45, cy + r * 0.7); g.lineTo(tx, ty); g.lineTo(cx + r * 0.1, cy + r * 0.9);
  g.closePath(); fillStroke(g, fill, lw);
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); fillStroke(g, fill, lw);
  g.beginPath(); g.moveTo(cx - r * 0.45, cy + r * 0.62); g.lineTo(cx + r * 0.08, cy + r * 0.82); g.strokeStyle = fill; g.lineWidth = lw * 1.4; g.stroke();
  paintText(g, glyph, cx, cy + r * 0.06, r * 1.45, C.paper, { strokeW: Math.max(1, r * 0.28) });
  g.restore();
}

function star4(g, x, y, r, fill) {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4, rr = i % 2 ? r * 0.38 : r;
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath(); g.fillStyle = fill; g.fill();
}

// ------------------------------------------------------------------ robot

/**
 * Boxy delivery bot, front-three-quarter view, centered on the cell center (cx, cy), cell size s.
 * face: 'normal' | 'carry' | 'fooled' | 'blocked'
 * look: [dx, dy] direction the eyes glance. zap: 0..1 electric flash. spin: phase for dizzy stars.
 */
export function drawRobot(g, cx, cy, s, colorIdx, { face = 'normal', look = [0, 0], carrying = false, zap = 0, lw = 1, bob = 0, spin = 0, danger = false } = {}) {
  const col = ROBOT_COLORS[(colorIdx - 1 + ROBOT_COLORS.length * 8) % ROBOT_COLORS.length];
  const bw = s * 0.8, bh = s * 0.7;
  const x = cx - bw / 2, y = cy - bh / 2 - s * 0.06 + bob;
  g.save();
  // shadow stays on the floor (doesn't bob)
  g.fillStyle = 'rgba(43,33,24,0.28)';
  g.beginPath(); g.ellipse(cx, cy + s * 0.32, s * 0.4 - bob * 0.3, s * 0.11, 0, 0, Math.PI * 2); g.fill();
  // wheels
  for (const wx of [x + s * 0.06, x + bw - s * 0.06 - s * 0.2]) {
    rrect(g, wx, y + bh - s * 0.08, s * 0.2, s * 0.14, s * 0.05); fillStroke(g, '#3B3430', lw * 0.8);
  }
  // antenna
  const ax = cx + s * 0.18, ay = y - s * 0.14;
  g.beginPath(); g.moveTo(ax, y + s * 0.02); g.lineTo(ax, ay); g.lineWidth = Math.max(1, lw * 0.9); g.strokeStyle = C.ink; g.stroke();
  g.beginPath(); g.arc(ax, ay, s * 0.065, 0, Math.PI * 2);
  fillStroke(g, face === 'blocked' || danger ? C.deny : face === 'fooled' ? C.hazard : col.light, lw * 0.8);
  // body: dark side band, base top, highlight
  rrect(g, x, y, bw, bh, s * 0.15); fillStroke(g, col.dark, 0);
  rrect(g, x, y, bw, bh - s * 0.15, s * 0.15); fillStroke(g, col.base, 0);
  g.fillStyle = col.light;
  rrect(g, x + s * 0.09, y + s * 0.05, bw * 0.36, Math.max(1, s * 0.06), s * 0.03); g.fill();
  rrect(g, x, y, bw, bh, s * 0.15); fillStroke(g, null, lw);
  // screen
  const sx = x + s * 0.12, sy = y + s * 0.13, sw = bw - s * 0.24, sh = s * 0.32;
  rrect(g, sx, sy, sw, sh, s * 0.08); fillStroke(g, C.screen, lw * 0.75);
  const ex1 = cx - s * 0.13 + look[0] * s * 0.03, ex2 = cx + s * 0.13 + look[0] * s * 0.03, ey = sy + sh / 2 + look[1] * s * 0.025;
  const er = s * 0.07;
  g.save();
  rrect(g, sx, sy, sw, sh, s * 0.08); g.clip();
  if (face === 'fooled') {
    g.strokeStyle = C.hazard; g.lineWidth = Math.max(1, s * 0.03); g.lineCap = 'round';
    for (const ex of [ex1, ex2]) {
      g.beginPath();
      const turns = 2.4 * Math.PI * 2, rot = spin * 3;
      for (let a = 0; a <= turns; a += 0.35) {
        const rr = er * 1.15 * a / turns;
        g.lineTo(ex + Math.cos(a + rot) * rr, ey + Math.sin(a + rot) * rr);
      }
      g.stroke();
    }
  } else if (face === 'blocked') {
    g.fillStyle = '#FFFFFF';
    for (const ex of [ex1, ex2]) { g.beginPath(); g.arc(ex, ey, er * 1.15, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = C.ink;
    for (const ex of [ex1, ex2]) { g.beginPath(); g.arc(ex, ey, Math.max(0.8, er * 0.38), 0, Math.PI * 2); g.fill(); }
  } else if (face === 'carry') {
    // focused: flat-topped eyes with a slight inward slant
    g.fillStyle = C.eye;
    for (const [ex, dir] of [[ex1, 1], [ex2, -1]]) {
      g.beginPath();
      g.moveTo(ex - er, ey - er * 0.2 - dir * er * 0.25);
      g.lineTo(ex + er, ey - er * 0.2 + dir * er * 0.25);
      g.lineTo(ex + er, ey + er * 0.5);
      g.arc(ex, ey + er * 0.5, er, 0, Math.PI);
      g.closePath(); g.fill();
    }
  } else {
    g.fillStyle = C.eye;
    for (const ex of [ex1, ex2]) { g.beginPath(); g.ellipse(ex, ey, er * 0.78, er * 1.15, 0, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = 'rgba(255,255,255,0.9)';
    for (const ex of [ex1, ex2]) { g.beginPath(); g.arc(ex - er * 0.25, ey - er * 0.45, Math.max(0.5, er * 0.28), 0, Math.PI * 2); g.fill(); }
  }
  // screen glare
  g.fillStyle = 'rgba(255,255,255,0.12)';
  g.beginPath(); g.moveTo(sx, sy + sh * 0.6); g.lineTo(sx + sw * 0.35, sy); g.lineTo(sx + sw * 0.5, sy); g.lineTo(sx, sy + sh); g.closePath(); g.fill();
  g.restore();
  // mouth grill
  g.strokeStyle = col.dark; g.lineWidth = Math.max(1, s * 0.035); g.lineCap = 'round';
  g.beginPath();
  for (const k of [-1, 0, 1]) { g.moveTo(cx + k * s * 0.1, sy + sh + s * 0.06); g.lineTo(cx + k * s * 0.1, sy + sh + s * 0.11); }
  g.stroke();

  if (zap > 0.05) {
    g.save();
    rrect(g, x, y, bw, bh, s * 0.15);
    g.fillStyle = `rgba(230,251,255,${0.55 * zap})`; g.fill();
    g.lineWidth = lw * 1.6; g.strokeStyle = `rgba(53,208,245,${zap})`; g.stroke();
    g.restore();
  }
  if (carrying) drawBox(g, cx - s * 0.02, y - s * 0.12, s * 0.46, { lw: lw * 0.85, rot: -0.06 });
  if (face === 'fooled') {
    const oy = (carrying ? y - s * 0.42 : y - s * 0.22);
    for (let i = 0; i < 2; i++) {
      const a = spin * 4 + i * Math.PI;
      star4(g, cx + Math.cos(a) * s * 0.3, oy + Math.sin(a) * s * 0.09, Math.max(2, s * 0.11), C.hazard);
    }
  }
  g.restore();
  return { top: y - s * 0.2 - (carrying ? s * 0.3 : 0), right: x + bw };
}
