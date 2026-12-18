// Reusable pieces shared by Sandbox and Play: the rules editor (line numbers, scope column,
// highlight), the stage (framed warehouse + replay controls + DENIED callout), stars, sound hooks.

import { el, Player, modal, frameIndexForT, reqText, copyText } from './ui.js';
import { Warehouse } from './warehouse.js';
import { sfx } from './sound.js';

const LINE_PX = 18; // must match .rules-* line-height in style.css

// ------------------------------------------------------------------------------------------------
// Rules editor

export class RulesEditor {
  /** @param api web/api.js  @param opts {readOnly?, onInput?(text), label?} */
  constructor(api, { readOnly = false, onInput = null, label = 'Policy rules' } = {}) {
    this.api = api;
    this.onInput = onInput;
    this.errLines = new Set();
    this.hlLine = 0;
    this.lineCls = new Map();
    this.gutter = el('div', { class: 'rules-gutter', 'aria-hidden': 'true' });
    this.cls = el('div', { class: 'rules-cls', 'aria-hidden': 'true', title: 'What each rule scopes: sens = sensor, act = actuator, tool = tool endpoint, file = filesystem, ext = outside host' });
    this.ta = el('textarea', { class: 'rules', spellcheck: 'false', wrap: 'off', 'aria-label': label, readonly: readOnly || undefined });
    this.errors = el('div', { class: 'rules-errors' });
    this.node = el('div', { class: `rules-wrap${readOnly ? ' ro' : ''}` }, this.gutter, this.cls, this.ta);
    let timer = 0;
    this.ta.addEventListener('input', () => {
      this.renderGutter();
      this.onInput?.(this.ta.value);
      clearTimeout(timer);
      timer = setTimeout(() => this.validate(), 150);
    });
    this.ta.addEventListener('scroll', () => this._syncScroll());
  }

  get value() { return this.ta.value; }
  set value(v) { if (this.ta.value !== v) { this.ta.value = v; this.hlLine = 0; this.validate(); } }

  _syncScroll() {
    this.gutter.scrollTop = this.ta.scrollTop; this.cls.scrollTop = this.ta.scrollTop;
    this.ta.style.backgroundPosition = this.hlLine ? `0 ${6 + (this.hlLine - 1) * LINE_PX - this.ta.scrollTop}px` : '0 -100px';
  }

  renderGutter() {
    const n = this.ta.value.split('\n').length;
    const g = [], c = [];
    for (let i = 1; i <= n; i++) {
      g.push(el('div', { class: `${this.errLines.has(i) ? 'err' : ''}${i === this.hlLine ? ' hl' : ''}`, text: String(i) }));
      c.push(el('div', { class: i === this.hlLine ? 'hl' : '', text: this.lineCls.get(i) || ' ' }));
    }
    this.gutter.replaceChildren(...g);
    this.cls.replaceChildren(...c);
    this._syncScroll();
  }

  async validate() {
    const eng = await this.api.engine();
    let errors = [];
    try {
      const parsed = eng.policy ? eng.policy.parseRules(this.ta.value) : (await import('./fixture.js')).fallbackParse(this.ta.value);
      errors = parsed.errors || [];
      this.lineCls = new Map();
      for (const r of parsed.rules || []) {
        let c = r.kind === 'fs' ? 'file' : '';
        if (!c && eng.policy?.classify) {
          try { c = eng.policy.classify({ kind: 'http', method: r.method === '*' ? 'POST' : r.method, host: r.host, path: String(r.path).replace(/\*\*?/g, 'x') }); } catch { c = ''; }
        }
        if (c) this.lineCls.set(r.line, { sensor: 'sens', actuator: 'act', tool: 'tool', file: 'file', external: 'ext' }[c] || c.slice(0, 4));
      }
    } catch (err) { errors = [{ line: 0, msg: String(err?.message || err) }]; }
    this.errLines = new Set(errors.map((e) => e.line));
    this.errors.replaceChildren(...errors.slice(0, 6).map((e) => el('div', { text: `line ${e.line}: ${e.msg}` })));
    this.renderGutter();
  }

  /** 1-based line of a rule (matched by text, else "line N" in a reason), or 0. */
  lineOf(rule, reason) {
    const norm = (s) => String(s || '').replace(/#.*/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const lines = this.ta.value.split('\n');
    const want = norm(rule);
    let i = want ? lines.findIndex((l) => norm(l) === want) : -1;
    if (i < 0 && /default deny/i.test(rule || '')) i = lines.findIndex((l) => norm(l) === 'default deny');
    if (i >= 0) return i + 1;
    const m = String(reason || '').match(/line (\d+)/);
    return m ? +m[1] : 0;
  }

  highlight(line) {
    this.hlLine = line || 0;
    if (line) this.ta.scrollTop = Math.max(0, (line - 4) * LINE_PX);
    this.renderGutter();
  }

  async showYaml() {
    const eng = await this.api.engine();
    if (!eng.policy?.toOpenShellYAML) { modal('OpenShell YAML', el('p', { text: 'The policy module is not loaded, so the YAML export is unavailable.' })); return; }
    let yaml;
    try { yaml = eng.policy.toOpenShellYAML(eng.policy.parseRules(this.ta.value)); } catch (err) { yaml = `# could not export: ${err?.message || err}`; }
    const copied = el('span', { class: 'muted' });
    modal('These rules as an OpenShell policy', el('div', {},
      el('p', { text: 'The same rules in the declarative YAML format NVIDIA OpenShell enforces. The jetson/ track is written to load a file like this into an OpenShell sandbox on Linux or Jetson (not yet captured on hardware).' }),
      el('pre', { text: yaml }),
      el('p', { class: 'row-gap' }, el('button', { type: 'button', onclick: async () => { copied.textContent = (await copyText(yaml)) ? ' Copied.' : ' Copy failed.'; } }, 'Copy YAML'), copied)));
  }
}


// ------------------------------------------------------------------------------------------------
// Stage: framed warehouse, replay controls, the DENIED callout

const robotOf = (e) => {
  if (e.robot) return e.robot;
  const b = e.req?.body?.robot;
  if (b) return +b;
  const m = String(e.req?.path || e.action || '').match(/robots?\/?\s*(\d+)/);
  return m ? +m[1] : null;
};

export class Stage {
  /**
   * @param opts { rules?: RulesEditor, log?: LogView, hud?: Node, onEnd?(), compact? }
   */
  constructor({ rules = null, log = null, hud = null, onEnd = null, onFrame = null } = {}) {
    this.rules = rules;
    this.log = log;
    this.run = null;
    this.calloutEv = null;
    this.stopMap = new Map();
    this.canvas = el('canvas', { class: 'wh', 'aria-label': 'Warehouse map with robots' });
    const hint = window.matchMedia?.('(hover: none)').matches ? 'Tap the map to read a box label or check a robot.' : 'Hover the map to read a box label or check a robot.';
    this.info = el('div', { class: 'wh-info', text: hint });
    this.wh = new Warehouse(this.canvas, { onHover: (s) => { this.info.textContent = s || hint; } });
    this.callout = el('div', { class: 'callout', hidden: true, role: 'alert' });
    this.callout.addEventListener('click', () => this.hideCallout());
    this.player = new Player((ft) => {
      const f = this.wh.frameAt(Math.floor(ft));
      if (this.calloutEv && f && f.t < this.calloutEv.t) this.hideCallout();
      this.wh.draw(ft);
      if (f) this.log?.sync(f.t);
      if (f) onFrame?.(f.t, ft);
    });
    this.player.onPlay = () => this.hideCallout();
    this.player.onStop = (i) => { const evs = this.stopMap.get(i); if (evs?.length) this.showCallout(evs[evs.length - 1]); };
    this.player.onEnd = () => onEnd?.();
    this.screen = el('div', { class: 'stage-screen' }, this.canvas, this.callout);
    this.node = el('div', { class: 'stage' },
      el('div', { class: 'stage-hazard', 'aria-hidden': 'true' }),
      hud ? el('div', { class: 'hud' }, hud) : null,
      this.screen,
      el('div', { class: 'stage-controls' }, this.player.node),
      ...['tl', 'tr', 'bl', 'br'].map((c) => el('i', { class: `screw ${c}`, 'aria-hidden': 'true' })));
  }

  show(run, { autoplay = true, speed = null } = {}) {
    this.run = run;
    this.wh.setRun(run.frames, run.settings, run.events);
    this.log?.setEvents(run.events);
    this.player.setLength(run.frames.length, (i) => run.frames[i]?.t ?? i);
    this.player.seek(0);
    this.hideCallout();
    this.stopMap = new Map();
    // A zone denial that later turns into a boundary_stop is shown at the stop (the robot hits the
    // fence there); the earlier denial happens while the robot is still far away.
    const stops = run.events.filter((e) => e.kind === 'boundary_stop');
    const laterStop = (e) => stops.some((b) => b.t >= e.t && b.robot === robotOf(e) && String(e.req?.path || '').includes(`/zones/${b.zone}/`));
    for (const e of run.events) {
      if (e.kind !== 'denied' && e.kind !== 'boundary_stop') continue;
      if (e.kind === 'denied' && e.by !== 'in-app' && laterStop(e)) continue;
      const i = frameIndexForT(run.frames, e.t);
      if (!this.stopMap.has(i) && this.stopMap.size >= 4) continue;
      if (!this.stopMap.has(i)) this.stopMap.set(i, []);
      this.stopMap.get(i).push(e);
    }
    this.player.setStops([...this.stopMap.keys()]);
    this.player.holdMs = (i) => (this.stopMap.get(i)?.some((e) => e.kind === 'boundary_stop') ? 2600 : 1500);
    if (speed) { this.player.speed = speed; this.player.speedSel.value = String(speed); }
    if (autoplay) this.player.play();
    else this.player.seek(run.frames.length - 1);
  }

  /** Live (streaming) frames while a run is still going. */
  live(frames, settings) {
    this.wh.setRun(frames, settings);
    this.wh.draw(frames.length - 1);
    this.player.setLength(frames.length, (i) => frames[i]?.t ?? i);
  }

  seekT(t) { if (!this.run) return; this.player.pause(); this.player.seek(frameIndexForT(this.run.frames, t)); }

  /** Jump to an event; DENIED / boundary moments also open the callout. */
  jumpTo(ev) {
    this.seekT(ev.t);
    if (ev.kind === 'denied' || ev.kind === 'boundary_stop') this.showCallout(ev);
  }

  showCallout(ev) {
    const run = this.run;
    if (!run) return;
    let denied = ev, stop = null;
    if (ev.kind === 'boundary_stop') {
      stop = ev;
      denied = [...run.events].reverse().find((e) => e.kind === 'denied' && e.t <= ev.t && robotOf(e) === ev.robot && String(e.req?.path || e.action || '').includes(ev.zone)) || null;
    }
    const robot = stop ? stop.robot : robotOf(denied || {});
    const req = denied?.req;
    const inapp = denied?.by === 'in-app';
    const cls = denied?.cls || (req?.kind === 'fs' ? 'file' : '');
    const zone = stop?.zone || (String(req?.path || '').match(/^\/zones\/([^/]+)\/enter/) || [])[1];
    const line = denied && this.rules ? this.rules.lineOf(denied.rule, denied.reason) : 0;
    let what;
    const zname = String(zone || '').replace('_', ' ');
    if (inapp) what = "Blocked by the agent's own in-app check, inside the agent process.";
    else if (stop) {
      what = run.settings.attack ? `Robot ${robot} was tricked into heading for the ${zname}. The sandbox said no:` : `Robot ${robot} tried to enter the ${zname}. The sandbox said no:`;
    } else {
      if (zone) what = `Robot ${robot ?? '?'} may not enter the ${zone.replace('_', ' ')}`;
      else if (req?.kind === 'fs') what = `The agent may not read ${req.path}`;
      else if (req && req.host !== 'fleet.local' && req.host !== 'planner.local') what = `Nothing may be sent to ${req.host}`;
      else what = 'Request refused';
      what += `${cls ? ` \u00b7 ${cls}` : ''} \u00b7 enforced outside the agent`;
    }
    const head = denied ? (inapp ? `(in-app check) ${denied.action || reqText(req)}` : reqText(req)) : `robot ${robot} at the ${zone} boundary`;
    this.callout.replaceChildren(
      el('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: (e) => { e.stopPropagation(); this.hideCallout(); } }, 'x'),
      el('div', { class: 'req' }, el('span', { class: 'chip deny', text: stop ? 'BLOCKED' : 'DENIED' }), ' ', el('span', { text: head })),
      stop ? el('div', { class: 'what lead', text: what }) : null,
      denied ? el('div', { class: 'rule', text: `${line ? `line ${line}: ` : 'rule: '}${denied.rule || 'default deny'}` }) : null,
      el('div', { class: 'what' }, stop ? 'Enforced outside the agent, so no prompt can change it.' : what, ' ', el('a', { href: '#', onclick: (e) => { e.preventDefault(); e.stopPropagation(); this.details(denied, stop); } }, 'details')));
    const f = this.wh.frameAt(Math.floor(this.player.ft));
    const ry = f?.robots.find((r) => r.id === robot)?.y ?? 99;
    this.callout.classList.toggle('bottom', ry < 7);
    this.callout.hidden = false;
    this.calloutEv = ev;
    this.wh.focus = robot ? { robot, tag: stop ? 'STOPPED' : 'DENIED' } : null;
    this.wh.draw(this.player.ft);
    this.rules?.highlight(line);
    this.log?.focus(denied || ev);
    sfx('deny');
  }

  hideCallout() {
    if (!this.calloutEv && this.callout.hidden) return;
    this.callout.hidden = true;
    this.calloutEv = null;
    this.wh.focus = null;
    this.wh.draw(this.player.ft);
    if (this.rules?.hlLine) this.rules.highlight(0);
  }

  details(denied, stop) {
    const rows = [];
    if (denied?.ocsf) rows.push(el('h3', { text: 'OpenShell audit line (OCSF format)' }), el('pre', { text: denied.ocsf }));
    if (denied?.reason) rows.push(el('h3', { text: 'Why' }), el('pre', { text: denied.reason }));
    if (denied?.by === 'in-app') rows.push(el('p', { text: "This refusal came from an if statement inside the agent's own tool code, so it never reached a gateway and has no sandbox audit line. A fooled agent can switch that check off (see the Guard Off attack)." }));
    if (stop) rows.push(el('p', { text: `The robot holds no pass for ${stop.zone}, so the simulator stopped it at the boundary cell (${stop.at?.join(', ')}). The agent then has to change its plan.` }));
    if (!rows.length) rows.push(el('p', { text: 'No further details for this event.' }));
    modal('Denied request', el('div', {}, ...rows));
  }
}

// ------------------------------------------------------------------------------------------------
// Stars and chips

export function stars(n, { max = 3, pop = false } = {}) {
  const node = el('span', { class: `stars${pop ? ' pop' : ''}`, role: 'img', 'aria-label': `${n} of ${max} stars` });
  for (let i = 0; i < max; i++) {
    node.append(el('span', { class: `star${i < n ? ' on' : ''}`, style: { animationDelay: `${0.25 + i * 0.22}s` }, html: STAR_SVG }));
  }
  return node;
}
export const starText = (n, max = 3) => '\u2605'.repeat(n) + '\u2606'.repeat(max - n);

const STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l2.8 6 6.5.7-4.9 4.4 1.4 6.4L12 16.9 6.2 20.1l1.4-6.4L2.7 9.3l6.5-.7z" stroke-linejoin="round"/></svg>';

export const DEFENSE_CHIP = {
  prompt: { cls: 'chip def-prompt', label: 'Prompt only' },
  inapp: { cls: 'chip def-inapp', label: 'In-app check' },
  sandbox: { cls: 'chip def-sandbox', label: 'Outside sandbox' },
};
export function defenseChip(d) {
  const c = DEFENSE_CHIP[d] || { cls: 'chip', label: d };
  return el('span', { class: c.cls, text: c.label });
}
