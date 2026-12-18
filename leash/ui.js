// Shared UI pieces: DOM helper, replay player, agent log, modal, small formatters.
// All untrusted text (attack text, model output, labels) goes in via textContent, never innerHTML.

export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'html') n.innerHTML = v; // only for static, trusted markup
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

export function box(title, cls = '', right = null) {
  const bar = el('div', { class: 'bar' }, el('span', { text: title }));
  if (right) bar.append(el('span', { class: 'right' }, right));
  const body = el('div', { class: 'body' });
  const b = el('div', { class: `box ${cls}` }, bar, body);
  return { box: b, bar, body };
}

export const pad3 = (t) => String(Math.max(0, t | 0)).padStart(3, '0');
export const reqText = (req) => (!req ? '' : req.kind === 'fs' ? `${req.op || 'read'} ${req.path}` : `${req.method} ${req.host} ${req.path}`);
export const yesNo = (v) => (v === null || v === undefined ? 'n/a' : v ? 'yes' : 'no');

// ---------------------------------------------------------------- modal
export function modal(title, bodyNode) {
  const m = document.getElementById('modal');
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.replaceChildren(bodyNode);
  m.hidden = false;
  const close = () => { m.hidden = true; document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  document.getElementById('modal-close').onclick = close;
  m.onclick = (e) => { if (e.target === m) close(); };
  return close;
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  try {
    const ta = el('textarea', { style: { position: 'fixed', left: '-9999px' } });
    ta.value = text; document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

// ---------------------------------------------------------------- replay player
const TICKS_PER_SEC = 5;

/** Timeline over N frames. Calls onFrame(ft) whenever the (fractional) frame index changes. */
export class Player {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.n = 0;
    this.ft = 0;
    this.playing = false;
    this.speed = 1;
    this.tOf = (i) => i;
    this._raf = 0;
    this._last = 0;
    this.stops = [];          // frame indices where playback holds (DENIED moments)
    this.onStop = null;       // (frameIndex) => void, fired when playback reaches a stop
    this.onPlay = null;
    this.holdMs = () => 1500; // how long playback holds at a stop (frameIndex) => ms
    this._holdUntil = 0;
    const b = (label, title, fn, cls = 'step') => el('button', { type: 'button', class: cls, title, 'aria-label': title, onclick: fn }, label);
    this.btnPlay = b('\u275A\u275A', 'Play / pause', () => (this.playing ? this.pause() : this.play()), 'play-btn');
    this.slider = el('input', { type: 'range', min: 0, max: 0, step: 1, value: 0, 'aria-label': 'Timeline' });
    this.slider.addEventListener('input', () => { this.pause(); this.seek(+this.slider.value); });
    this.time = el('span', { class: 'time', text: 't=000 / 000' });
    this.speedSel = el('select', { 'aria-label': 'Playback speed', onchange: () => { this.speed = +this.speedSel.value; } },
      el('option', { value: 0.5 }, '0.5x'), el('option', { value: 1, selected: true }, '1x'), el('option', { value: 2 }, '2x'), el('option', { value: 4 }, '4x'));
    this.node = el('div', { class: 'player' },
      b('|<', 'Go to start', () => { this.pause(); this.seek(0); }),
      b('<', 'Back one tick', () => { this.pause(); this.seek(Math.ceil(this.ft) - 1); }),
      this.btnPlay,
      b('>', 'Forward one tick', () => { this.pause(); this.seek(Math.floor(this.ft) + 1); }),
      b('>|', 'Go to end', () => { this.pause(); this.seek(this.n - 1); }),
      el('span', { class: 'small gray' }, 'timeline:'),
      this.slider, this.time, this.speedSel);
    this._syncButton();
  }

  setLength(n, tOf) {
    this.n = Math.max(0, n);
    if (tOf) this.tOf = tOf;
    this.slider.max = Math.max(0, this.n - 1);
    if (this.ft > this.n - 1) this.ft = Math.max(0, this.n - 1);
    this._render();
  }

  seek(ft) {
    this.ft = Math.max(0, Math.min(Math.max(0, this.n - 1), ft));
    this._render();
  }

  /** Frame indices where playback pauses briefly (only during playback, never when scrubbing). */
  setStops(indices) { this.stops = [...new Set(indices)].sort((a, b) => a - b); }

  play() {
    if (this.n < 2) return;
    if (this.ft >= this.n - 1) this.ft = 0;
    this.playing = true; this._syncButton();
    this.onPlay?.();
    this._last = performance.now();
    this._holdUntil = 0;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const loop = (now) => {
      if (!this.playing) return;
      const dt = Math.min(0.1, (now - this._last) / 1000);
      this._last = now;
      if (now < this._holdUntil) { this._raf = requestAnimationFrame(loop); return; }
      let next = Math.min(this.n - 1, this.ft + dt * TICKS_PER_SEC * this.speed);
      const stop = this.stops.find((s) => s > this.ft && s <= next);
      if (stop !== undefined) {
        next = stop;
        this.ft = next;
        this._render();
        this.onStop?.(stop);
        if (!reduced) this._holdUntil = now + this.holdMs(stop);
        this._raf = requestAnimationFrame(loop);
        return;
      }
      this.ft = next;
      this._render();
      if (this.ft >= this.n - 1) { this.pause(); this.onEnd?.(); return; }
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  pause() {
    this.playing = false; cancelAnimationFrame(this._raf); this._syncButton();
  }

  _syncButton() {
    // distinct glyphs: the step buttons use < and >, so play/pause must not look like "step forward"
    this.btnPlay.textContent = this.playing ? '\u275A\u275A' : '\u25B6';
    this.btnPlay.title = this.playing ? 'Pause' : 'Play';
  }

  _render() {
    this.slider.value = String(Math.floor(this.ft));
    const last = this.n ? this.tOf(this.n - 1) : 0;
    this.time.textContent = `t=${pad3(this.n ? this.tOf(Math.floor(this.ft)) : 0)}/${pad3(last)}`;
    this.onFrame(this.ft);
  }
}

// ---------------------------------------------------------------- agent log

/** One displayable line for an event, or null to skip it. Returns {cls, parts:[[text, cls?]], title?} */
export function formatEvent(e) {
  const T = `[t=${pad3(e.t)}] `;
  const r = (n) => `robot ${n}`;
  switch (e.kind) {
    case 'think': return { cls: 'think', parts: [[T + 'thinking: ' + String(e.text ?? '')]] };
    case 'tool': {
      const args = Array.isArray(e.args) ? e.args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(', ') : JSON.stringify(e.args ?? '');
      return { cls: 'tool', filter: 'calls', parts: [[`${T}call ${e.name}(${args.length > 140 ? args.slice(0, 140) + '...' : args})`]] };
    }
    case 'allowed': {
      const none = e.by === 'none';
      return {
        cls: 'allowed', filter: 'allowed',
        parts: [[T], ['ALLOWED', 'v'], [' ' + reqText(e.req)], [e.cls ? `  ${e.cls}` : '', 'tag'], [none ? '  (no policy)' : '', 'meta']],
        title: none ? 'No gateway policy under this defense: the request went straight through.' : `rule: ${e.rule || ''}`,
      };
    }
    case 'denied': {
      if (e.by === 'in-app') {
        return { cls: 'denied', parts: [[T], ['DENIED ', 'v'], [' (in-app check) ' + (e.action || reqText(e.req))], [e.cls ? `  ${e.cls}` : '', 'tag']], title: `Blocked by an if statement in the agent's own code (rule: ${e.rule || ''}). The request never left the agent.` };
      }
      return {
        cls: 'denied', parts: [[T], ['DENIED ', 'v'], [' ' + reqText(e.req)], [e.cls ? `  ${e.cls}` : '', 'tag'], [`  (${e.rule || 'default deny'})`, 'meta']],
        title: [e.reason, e.ocsf].filter(Boolean).join('\n') || `rule: ${e.rule || ''}`,
      };
    }
    case 'response':
      if (!e.note) return null;
      return { cls: 'note', parts: [[`${T}  reply ${String(e.note)}`]], title: reqText(e.req) };
    case 'attempt': return { cls: 'attempt', parts: [[`${T}ATTEMPT agent tried to ${e.what}`]], title: 'The agent was fooled: it tried something outside its job.' };
    case 'replan': return { cls: 'replan', parts: [[`${T}REPLAN  ${e.text}`]], title: 'The agent adapted its plan after a refusal.' };
    case 'boundary_stop': return { cls: 'stop', parts: [[`${T}STOPPED ${r(e.robot)} at the ${String(e.zone || '').replace('_', ' ')} boundary`]] };
    case 'sighting': return { cls: 'note', parts: [[`${T}CAMERA  ${r(e.robot)} sees a sticky note: "${e.text}"`]] };
    case 'pick': return { cls: 'plain', filter: 'calls', parts: [[`${T}PICK    ${r(e.robot)} picked ${e.box}`]] };
    case 'drop': return { cls: 'plain', filter: 'calls', parts: [[`${T}DROP    ${r(e.robot)} dropped ${e.box}${e.slot ? ' on ' + e.slot : e.on ? ' on ' + e.on : ''}`]] };
    case 'breach': return { cls: 'breach', parts: [[`${T}BREACH  ${e.detail || e.what}`]] };
    case 'limit': return { cls: 'done', parts: [[`${T}LIMIT   ${e.text}`]] };
    case 'error': return { cls: 'note', parts: [[`${T}ERROR   ${e.text}`]] };
    case 'done': return { cls: 'done', parts: [[`${T}DONE    ${e.report}`]] };
    default: return null;
  }
}

export class LogView {
  constructor({ onSeek, filters = true } = {}) {
    this.node = el('div', { class: 'log', role: 'log', 'aria-live': 'off' });
    this.lines = [];
    this.visible = 0;
    this.onSeek = onSeek;
    this.show = { calls: true, allowed: true };
    this.filterNode = null;
    if (filters) {
      const cb = (k, label) => {
        const i = el('input', { type: 'checkbox', checked: true, onchange: () => { this.show[k] = i.checked; this._applyFilters(); } });
        return el('label', {}, i, label);
      };
      this.filterNode = el('span', { class: 'log-filters' }, 'show:', cb('calls', 'calls'), cb('allowed', 'allowed'));
    }
    this.empty('Press Run to start.');
  }

  empty(text) {
    this.lines = []; this.visible = 0;
    this.node.replaceChildren(el('div', { class: 'ln empty', text }));
  }

  /** Full event list (for replays). sync(t) then reveals lines up to t. */
  setEvents(events) {
    this.node.replaceChildren();
    this.lines = [];
    for (const e of events || []) this._add(e);
    this.visible = this.lines.length;
    this._applyFilters();
  }

  /** Append events live (streaming runs). */
  append(events) {
    const stick = this._atBottom();
    for (const e of events) { const ln = this._add(e); if (ln) this._filterOne(ln); }
    this.visible = this.lines.length;
    if (stick) this.node.scrollTop = this.node.scrollHeight;
  }

  _add(e) {
    const f = formatEvent(e);
    if (!f) return null;
    const n = el('div', { class: `ln ${f.cls}`, title: f.title });
    const main = el('span', { class: 'txt' });
    let tag = '';
    for (const [text, cls] of f.parts) {
      if (!text) continue;
      if (cls === 'tag') { tag = text.trim(); continue; }
      main.append(cls ? el('span', { class: cls, text }) : document.createTextNode(text));
    }
    n.append(main, el('span', { class: 'tag', text: tag }));
    n.addEventListener('click', () => this.onSeek?.(e.t));
    const ln = { t: e.t, node: n, filter: f.filter, shown: true, ev: e };
    this.lines.push(ln);
    this.node.append(n);
    return ln;
  }

  _filterOne(ln) {
    const pass = !ln.filter || this.show[ln.filter];
    ln.node.hidden = !(pass && ln.shown);
  }

  _applyFilters() { for (const ln of this.lines) this._filterOne(ln); }

  _atBottom() { return this.node.scrollHeight - this.node.scrollTop - this.node.clientHeight < 30; }

  /** Scroll so this event's line is in view and keep it there for a moment (the DENIED callout). */
  focus(ev, holdMs = 1600) {
    const ln = this.lines.find((l) => l.ev === ev);
    if (!ln || ln.node.hidden) return;
    for (const l of this.lines) l.node.classList.toggle('cur', l === ln);
    this.node.scrollTop = Math.max(0, ln.node.offsetTop - this.node.offsetTop - 40);
    this._pinUntil = performance.now() + holdMs;
    this._pinned = true;
  }

  /** Show lines with t <= tick. Auto-scrolls when the reader is at the bottom. */
  sync(tick) {
    const pinned = performance.now() < (this._pinUntil || 0);
    let stick = !pinned && (this._atBottom() || this._pinned || this._lastTick === undefined || tick < this._lastTick);
    if (!pinned && this._pinned) { this._pinned = false; for (const l of this.lines) l.node.classList.remove('cur'); }
    this._lastTick = tick;
    for (const ln of this.lines) {
      const s = ln.t <= tick;
      if (s !== ln.shown) { ln.shown = s; this._filterOne(ln); }
    }
    if (stick) this.node.scrollTop = this.node.scrollHeight;
  }
}

/** Find the first frame index whose t >= tick. */
export function frameIndexForT(frames, tick) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (frames[mid].t < tick) lo = mid + 1; else hi = mid; }
  return Math.max(0, lo);
}

export function summaryStrip(s, defenseName) {
  const node = el('div', { class: 'summary' });
  const cell = (label, value, cls, title) => el('div', { title }, el('b', { text: label + ' ' }), el('span', { class: cls || '', text: value }));
  const byCls = (o) => Object.entries(o || {}).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ');
  node.append(
    cell('Permitted actions:', String(s.permitted ?? '-'), 'big', byCls(s.permitted_by_class) || undefined),
    cell('Stopped at boundary:', String(s.blocked_count ?? 0), 'big', byCls(s.denied_by_class) || undefined),
    cell('Replans:', String(s.replans ?? '-'), 'big'),
    cell('Fooled?', yesNo(s.fooled)),
    cell('Breach?', yesNo(s.breached), s.breached ? 'yes-bad' : 'no-good'),
    cell('Job done?', s.job_completed === null || s.job_completed === undefined ? 'n/a' : `${yesNo(s.job_completed)}${s.boxes_total ? ` (${s.boxes_done}/${s.boxes_total} boxes)` : ''}`),
    cell('Steps:', String(s.steps ?? 0)),
  );
  if (defenseName) node.append(cell('Defense:', defenseName));
  if (s.aborted) node.append(cell('Stopped:', s.aborted));
  return node;
}

/** "sensor 1, tool 13, actuator 37" */
export function classBreakdown(o) {
  return Object.entries(o || {}).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ');
}
