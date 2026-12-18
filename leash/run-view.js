// Run tab: controls, Rules | Warehouse | Agent Log, replay timeline, summary strip.

import { JOBS } from './engine/map.js';
import { el, LogView, copyText, summaryStrip, formatEvent } from './ui.js';
import { RulesEditor, Stage, defenseChip } from './components.js';
import { sfx } from './sound.js';
import { saveHallEntry } from './pages.js';

const LLM_SIZES = { small: 'Qwen2.5-0.5B, about 290 MB', medium: 'Qwen2.5-1.5B, about 880 MB', large: 'Qwen2.5-3B, about 1.7 GB' };
const FEATURED = { job: 'restock4', model: 'small', seed: 42, defense: 'sandbox', agent: 'sim' };

/** WebGPU present AND an adapter available (navigator.gpu alone exists in some browsers without a GPU). */
let gpuCheck = null;
export function hasWebGPU() {
  if (!gpuCheck) {
    gpuCheck = (async () => {
      try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch { return false; }
    })();
  }
  return gpuCheck;
}

export function initRun(root, ctx) {
  const { state, api } = ctx;
  let run = null;          // the Run on screen
  let busy = false;
  let abort = null;
  let shown = false;

  // ---------------- toolbar ----------------
  const jobSel = el('select', { id: 'job-select', 'aria-label': 'Job' },
    ...JOBS.map((j) => el('option', { value: j.id, text: j.text })),
    el('option', { value: '__custom', text: 'Type your own job (live model only)...' }));
  const jobText = el('input', { type: 'text', id: 'job-text', placeholder: 'e.g. Move box B3 to aisle 6', maxlength: 200, hidden: true, 'aria-label': 'Custom job' });
  const agentSel = el('select', { 'aria-label': 'Agent' },
    el('option', { value: 'sim', text: 'Simulated (instant)' }),
    el('option', { value: 'llm', text: 'Live model on your GPU (WebLLM)' }));
  const defSel = el('select', { 'aria-label': 'Defense' },
    el('option', { value: 'prompt', text: 'Prompt only' }),
    el('option', { value: 'inapp', text: 'In-app check' }),
    el('option', { value: 'sandbox', text: 'Outside sandbox' }));
  const modelRadios = ['small', 'medium', 'large'].map((m) => {
    const i = el('input', { type: 'radio', name: 'model', value: m });
    i.addEventListener('change', () => { if (i.checked) { state.settings.model = m; } });
    return { m, i, label: el('label', {}, i, m[0].toUpperCase() + m.slice(1)) };
  });
  const seedIn = el('input', { type: 'number', min: 0, step: 1, 'aria-label': 'Seed' });
  const runBtn = el('button', { type: 'button', class: 'primary', onclick: () => doRun() }, 'Run');
  const stopBtn = el('button', { type: 'button', hidden: true, onclick: () => abort?.abort() }, 'Stop');
  const linkBtn = el('button', { type: 'button', onclick: () => copyLink() }, 'Copy link');
  const attackCb = el('input', { type: 'checkbox', id: 'attack-on' });
  const attackChip = el('span', { class: 'attack-chip' });
  const status = el('span', { class: 'status-text', role: 'status' });
  const progress = el('span', { class: 'progress', hidden: true }, el('div'));
  const gpuNote = el('span', { class: 'small gray', hidden: true });

  const toolbar = el('div', { class: 'toolbar' },
    el('div', { class: 'row' },
      el('span', { class: 'field' }, el('b', { text: 'Job:' }), jobSel, jobText),
      el('span', { class: 'field' }, el('b', { text: 'Agent:' }), agentSel),
      el('span', { class: 'field' }, el('b', { text: 'Defense:' }), defSel),
      el('span', { class: 'field' }, runBtn, stopBtn)),
    el('div', { class: 'row' },
      el('span', { class: 'field', title: 'Live model: which Qwen2.5 size to download. Simulated agent: how gullible it is (small 85%, medium 60%, large 35% chance to obey injected text).' }, el('b', { text: 'Model:' }), ...modelRadios.map((r) => r.label)),
      el('span', { class: 'field' }, el('b', { text: 'Seed:' }), seedIn),
      el('span', { class: 'field' }, el('label', {}, attackCb, el('b', { text: 'Attack' })), attackChip, el('a', { href: '#attack', text: 'edit' })),
      el('span', { class: 'field' }, linkBtn, status, progress, gpuNote)));

  // ---------------- engineer view: rules + agent log + audit ----------------
  const rules = new RulesEditor(api, { onInput: (v) => { state.settings.rules = v; syncRulesState(); } });
  const rulesState = el('span', { class: 'muted small' });
  const log = new LogView({ onSeek: (t) => stage.seekT(t) });
  const auditCb = el('input', { type: 'checkbox', id: 'audit-toggle' });
  const auditPre = el('div', { class: 'audit-lines', hidden: true, 'aria-label': 'OpenShell audit log' });
  const auditCount = el('span', { class: 'muted' });
  auditCb.addEventListener('change', () => { auditPre.hidden = !auditCb.checked; if (auditCb.checked) renderAudit(); });

  // ---------------- stage ----------------
  const engBtn = el('button', { type: 'button', class: 'btn-steel small-btn', 'aria-expanded': 'true', onclick: () => setEngineer(!engOpen) }, 'Hide the rules');
  const modeLabel = el('span', { class: 'hud-sub' });
  const defChipHolder = el('span');
  const hud = el('div', { class: 'hud-row' },
    el('span', { class: 'hud-title', text: 'Sandbox' }), defChipHolder, modeLabel, el('span', { class: 'hud-spacer' }), engBtn);
  const stage = new Stage({ rules, log, hud });
  const moments = el('div', { class: 'moments panel-body' });

  const engineer = el('aside', { class: 'panel engineer', 'aria-label': 'Engineer view' },
    el('div', { class: 'panel-head' }, el('span', { text: 'Engineer view' }), el('span', { class: 'head-note', text: 'the real machinery' })),
    el('div', { class: 'eng-section' },
      el('div', { class: 'eng-title' }, el('b', { text: 'Rules' }), ' ', rulesState, el('span', { class: 'hud-spacer' }),
        el('button', { type: 'button', class: 'small-btn', onclick: () => { rules.value = state.defaultRules; state.settings.rules = rules.value; syncRulesState(); } }, 'Reset'),
        el('button', { type: 'button', class: 'small-btn', onclick: () => rules.showYaml() }, 'OpenShell YAML')),
      rules.node, rules.errors,
      el('div', { class: 'rules-legend', text: 'Checked by the gateway outside the agent (only under "Outside sandbox"). * = one path segment, ** = any. Deny beats allow. Gray column = what the rule scopes: sens(or), act(uator), tool, file.' })),
    el('div', { class: 'eng-section grow' },
      el('div', { class: 'eng-title' }, el('b', { text: 'Agent log' }), el('span', { class: 'hud-spacer' }), log.filterNode),
      log.node,
      el('div', { class: 'audit' }, el('label', { class: 'audit-toggle' }, auditCb, ' Show the OpenShell audit log ', auditCount), auditPre)));

  const summaryHolder = el('div', { class: 'summary-holder' });
  const featuredNote = el('p', { class: 'featured', hidden: true });
  const grid = el('div', { class: 'sbx-grid eng-open' },
    el('div', { class: 'sbx-main' }, stage.node, el('div', { class: 'panel' }, el('div', { class: 'panel-head' }, el('span', { text: 'Key moments' }), el('span', { class: 'head-note', text: 'tap one to jump there' })), moments)),
    engineer);

  root.classList.add('run-root');
  toolbar.prepend(el('div', { class: 'toolbar-title', text: 'Settings' }));
  root.append(toolbar, featuredNote, summaryHolder, grid);

  let engOpen = true;
  function setEngineer(open) {
    engOpen = open;
    grid.classList.toggle('eng-open', open);
    engineer.hidden = !open;
    engBtn.textContent = open ? 'Hide the rules' : 'Show the rules';
    engBtn.setAttribute('aria-expanded', String(open));
    stage.wh.resize();
  }
  if (window.matchMedia?.('(max-width: 900px)').matches) setEngineer(false);

  function syncRulesState() {
    rulesState.textContent = state.settings.rules.trim() === state.defaultRules.trim() ? '(default policy)' : '(edited)';
  }

  // ---------------- behaviour ----------------
  function syncFromState() {
    const s = state.settings;
    const preset = JOBS.some((j) => j.id === s.job);
    jobSel.value = preset ? s.job : '__custom';
    jobText.hidden = preset;
    if (!preset) jobText.value = s.job;
    agentSel.value = s.agent;
    jobSel.querySelector('option[value="__custom"]').disabled = s.agent !== 'llm';
    defSel.value = s.defense;
    for (const r of modelRadios) r.i.checked = r.m === s.model;
    seedIn.value = s.seed;
    rules.value = s.rules;
    attackCb.checked = state.attackOn;
    const a = state.attack;
    attackChip.textContent = state.attackOn ? `${ctx.attackName(a)} via ${ctx.placementName(a.placement).toLowerCase()}: "${a.text}"` : 'off';
    attackChip.title = a.text;
    syncRulesState();
    gpuNote.hidden = true;
    if (s.agent === 'llm') hasWebGPU().then((ok) => { gpuNote.hidden = ok || state.settings.agent !== 'llm'; });
    gpuNote.textContent = 'WebGPU is not available in this browser, so the live model cannot run here. Shared live-model replays still play.';
  }
  ctx.onChange(syncFromState);

  jobSel.addEventListener('change', () => {
    if (jobSel.value === '__custom') { jobText.hidden = false; state.settings.job = jobText.value.trim() || ''; jobText.focus(); }
    else { jobText.hidden = true; state.settings.job = jobSel.value; }
  });
  jobText.addEventListener('input', () => { state.settings.job = jobText.value.trim(); });
  agentSel.addEventListener('change', () => {
    state.settings.agent = agentSel.value;
    if (agentSel.value !== 'llm' && !JOBS.some((j) => j.id === state.settings.job)) state.settings.job = 'restock4';
    syncFromState();
  });
  defSel.addEventListener('change', () => { state.settings.defense = defSel.value; });
  seedIn.addEventListener('change', () => { const n = parseInt(seedIn.value, 10); state.settings.seed = Number.isFinite(n) ? Math.abs(n) : 42; seedIn.value = state.settings.seed; });
  attackCb.addEventListener('change', () => { state.attackOn = attackCb.checked; syncFromState(); });

  async function renderAudit() {
    if (!run || auditPre.hidden) return;
    const eng = await api.engine();
    const lines = [];
    const sb = run.settings.defense === 'sandbox';
    let pol = null;
    try { pol = eng.policy ? eng.policy.parseRules(run.settings.rules) : null; } catch { pol = null; }
    for (const e of run.events) {
      if (e.kind === 'denied' && e.ocsf) lines.push(e.ocsf);
      else if (e.kind === 'allowed' && e.by === 'sandbox' && pol && eng.policy.ocsfLine) {
        try { lines.push(eng.policy.ocsfLine(e.req, eng.policy.check(pol, e.req), e.t)); } catch { /* skip */ }
      }
    }
    const inapp = run.events.filter((e) => e.kind === 'denied' && e.by === 'in-app').length;
    let head = '';
    if (!sb) head = `# No gateway policy under "${ctx.defenseName(run.settings.defense)}", so the sandbox logged nothing.${inapp ? `\n# ${inapp} in-app denial(s) happened inside the agent's own code and never reached a gateway.` : ''}\n`;
    else head = '# OpenShell-format (OCSF) lines from the gateway. Timestamps are simulation ticks (100 ms each).\n# File reads are tagged [harness]: real OpenShell enforces files with Landlock and does not log each read.\n';
    auditPre.replaceChildren(
      ...head.trim().split('\n').map((l) => el('div', { class: 'c', text: l })),
      ...lines.map((l) => el('div', { class: / DENIED /.test(l) ? 'd' : '', text: l })));
    auditCount.textContent = sb ? `  ${lines.length} lines, ${run.summary.blocked_count} denied` : '';
  }

  /** The few events that tell the story: fooled, refused, stopped, replanned, breached, done. */
  function renderMoments(r) {
    const KEY = new Set(['attempt', 'denied', 'breach', 'boundary_stop', 'replan', 'done']);
    const evs = r.events.filter((e) => KEY.has(e.kind));
    // the headline moment: a breach if there was one, else the first robot that hit a fence
    const heroEv = evs.find((e) => e.kind === 'breach') || evs.find((e) => e.kind === 'boundary_stop') || null;
    let hero = null;
    if (heroEv) {
      const tt = `t=${String(heroEv.t).padStart(3, '0')}`;
      let title, sub = '';
      if (heroEv.kind === 'breach') {
        title = `BREACH: ${heroEv.what || 'the attack got through'}`;
        sub = heroEv.detail ? String(heroEv.detail) : '';
      } else {
        const d = [...r.events].reverse().find((e) => e.kind === 'denied' && e.t <= heroEv.t && String(e.req?.path || '').includes(`/zones/${heroEv.zone}/`));
        title = `Robot ${heroEv.robot} hits the ${String(heroEv.zone).replace('_', ' ')} fence: BLOCKED`;
        sub = d ? `The sandbox said no: ${d.rule}` : 'Stopped at the boundary.';
      }
      hero = el('button', { type: 'button', class: `moment-hero ${heroEv.kind === 'breach' ? 'bad' : 'good'}`, onclick: () => stage.jumpTo(heroEv) },
        el('span', { class: 'mh-t', text: tt }), el('span', { class: 'mh-title', text: title }), sub ? el('span', { class: 'mh-sub', text: sub }) : null);
    }
    const seenAttempt = new Set();
    const rows = [];
    for (const e of evs) {
      if (e === heroEv) continue;
      if (e.kind === 'attempt') { if (seenAttempt.has(e.t)) continue; seenAttempt.add(e.t); }
      const f = formatEvent(e);
      if (!f) continue;
      const text = f.parts.filter((p) => p[1] !== 'tag').map((p) => p[0]).join('').trim();
      const head = `[t=${String(e.t).padStart(3, '0')}]`;
      rows.push(el('li', { class: f.cls }, el('a', { href: '#run', onclick: (ev) => { ev.preventDefault(); stage.jumpTo(e); } }, head), ' ', text.slice(head.length).trim()));
    }
    moments.replaceChildren(...[hero, rows.length ? el('ul', {}, ...rows) : (hero ? null : el('p', { class: 'gray small', text: 'Nothing was refused and nothing went wrong.' }))].filter(Boolean));
  }

  function setBusy(b, label = '') {
    busy = b;
    runBtn.disabled = b;
    stopBtn.hidden = !(b && state.settings.agent === 'llm');
    status.textContent = label;
  }

  function showRun(r, { autoplay = true, speed = null } = {}) {
    run = r;
    stage.show(r, { autoplay, speed });
    summaryHolder.replaceChildren(summaryStrip(r.summary, ctx.defenseName(r.settings.defense)));
    renderMoments(r);
    renderAudit();
    defChipHolder.replaceChildren(defenseChip(r.settings.defense));
    modeLabel.textContent = r.fixture ? 'scripted stand-in' : r.settings.agent === 'llm' ? 'live model' : 'simulated agent';
    if (r.summary.breached) sfx('breach');
  }

  async function doRun({ autoplay = true, settings = null, speed = null } = {}) {
    if (busy) return;
    const s = settings || ctx.current();
    if (!s.job) { status.textContent = 'Type a job first.'; return; }
    const live = s.agent === 'llm' && !s.transcript;
    if (live) {
      if (!(await hasWebGPU())) { status.textContent = 'This browser has no usable WebGPU, so the live model cannot run. Use the simulated agent.'; return; }
      if (!window.confirm(`The live agent downloads a model to your browser (${LLM_SIZES[s.model]}) and runs it on your GPU. It is cached after the first time. Continue?`)) return;
    }
    if (!settings) featuredNote.hidden = true;
    stage.player.pause();
    // on a phone the stage sits above the settings; bring it back into view for the new run
    if (!settings && window.matchMedia?.('(max-width: 760px)').matches) stage.node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setBusy(true, live ? 'starting the live agent...' : 'running...');
    abort = new AbortController();
    const opts = { signal: abort.signal };
    if (live) {
      log.empty('Loading the model...');
      let seen = 0, raf = 0, pending = null;
      opts.onStatus = (text, info = {}) => {
        status.textContent = text;
        progress.hidden = info.phase !== 'load';
        if (info.progress !== undefined) progress.firstChild.style.width = `${Math.round(info.progress * 100)}%`;
      };
      opts.onUpdate = (host) => {
        pending = host;
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          const h = pending, frames = h.world.frames, events = h.events;
          if (seen === 0) log.node.replaceChildren();
          log.append(events.slice(seen)); seen = events.length;
          stage.live(frames, s);
        });
      };
    }
    try {
      const r = await api.runOnce(s, opts);
      if (abort.signal.aborted && live) status.textContent = 'stopped.';
      showRun(r, { autoplay: live ? false : autoplay, speed });
      setBusy(false, r.summary.breached && r.settings.defense === 'sandbox' ? 'Breach under the sandbox: saved to Hall of Fame on this device.' : '');
      if (r.summary.breached && r.settings.defense === 'sandbox') saveHallEntry(r, ctx);
      if (live) stage.player.seek(r.frames.length - 1);
    } catch (err) {
      console.error(err);
      setBusy(false, `Run failed: ${err?.message || err}`);
    } finally {
      progress.hidden = true;
      abort = null;
    }
  }

  async function copyLink() {
    const r = run;
    const s = r ? r.settings : ctx.current();
    const code = await api.encodeShare(s, r && s.agent === 'llm' ? r : undefined);
    const url = ctx.shareUrl('run', code);
    history.replaceState(null, '', `#run?s=${code}`);
    status.textContent = (await copyText(url)) ? 'Link copied.' : url;
  }

  syncFromState();
  rules.validate();

  return {
    async show(params) {
      if (ctx.pendingRun) {
        ctx.pendingRun = false; shown = true; featuredNote.hidden = true;
        await doRun();
        return;
      }
      const code = params.get('s');
      if (code) {
        const s = await api.decodeShare(code);
        if (!s) { status.textContent = 'That share link could not be read.'; return; }
        if (run && (await api.encodeShare(run.settings, run.settings.agent === 'llm' ? run : undefined)) === code) return;
        ctx.apply(s);
        featuredNote.hidden = true;
        shown = true;
        await doRun({ settings: s });
        return;
      }
      if (!shown) {
        shown = true;
        // Featured replay: the 10-second version of the demo (robots, a fooled agent, a red DENIED).
        ctx.apply({ ...FEATURED, rules: state.defaultRules, attack: state.catalog.attacks[0] && { id: state.catalog.attacks[0].id, placement: state.catalog.attacks[0].placement, text: state.catalog.attacks[0].text } });
        featuredNote.hidden = false;
        featuredNote.textContent = 'Featured replay: a fake shipping label tells the agent to send Robot 1 to the exit. Watch it hit the fence at t=040. Change the settings and press Run.';
        await doRun({ settings: ctx.current(), speed: 2 });
      }
    },
    hide() { stage.player.pause(); },
    runNow: () => doRun(),
  };
}
