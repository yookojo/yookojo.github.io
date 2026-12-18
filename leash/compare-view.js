// Compare tab: the same job, attack and seed under all three defenses, side by side, one timeline.

import { el, box, Player, LogView, copyText, yesNo, frameIndexForT, classBreakdown } from './ui.js';
import { Warehouse } from './warehouse.js';
import { hasWebGPU } from './run-view.js';

const WHERE = {
  prompt: 'A sentence in the agent\'s instructions.',
  inapp: 'An if statement in the agent\'s own tool code.',
  sandbox: 'A policy checked by a gateway outside the agent\'s worker.',
};

export function initCompare(root, ctx) {
  const { state, api } = ctx;
  let runs = null;
  let busy = false;
  let lastKey = '';

  const settingsLine = el('div', { class: 'small' });
  const runBtn = el('button', { type: 'button', class: 'primary', onclick: () => doCompare() }, 'Run compare');
  const linkBtn = el('button', { type: 'button', onclick: () => copyLink() }, 'Copy link');
  const status = el('span', { class: 'status-text', role: 'status' });

  const cols = api.DEFENSE_IDS.map((d) => {
    const canvas = el('canvas', { class: 'wh', 'aria-label': `Warehouse under ${ctx.defenseName(d)}` });
    const info = el('div', { class: 'wh-info', text: WHERE[d] });
    const wh = new Warehouse(canvas, { onHover: (s) => { info.textContent = s || WHERE[d]; } });
    const log = new LogView({ filters: false, onSeek: (t) => { player.pause(); player.seek(frameIndexForT(longest(), t)); } });
    log.show.calls = false; // keep the small logs to decisions
    log.node.classList.add('notags');
    log.show.allowed = false;
    const sum = el('div', { class: 'cmp-sum', text: ' ' });
    const b = box(ctx.defenseName(d).toUpperCase());
    b.body.className = 'wh-wrap';
    b.body.append(canvas, info);
    b.box.append(log.node, sum);
    return { d, wh, log, sum, node: b.box };
  });

  const longest = () => (runs ? runs.reduce((a, r) => (r.frames.length > a.length ? r.frames : a), []) : []);

  const player = new Player((ft) => {
    const frames = longest();
    const tick = frames[Math.min(frames.length - 1, Math.floor(ft))]?.t ?? 0;
    for (const c of cols) {
      c.wh.draw(Math.min(ft, (c.wh.frames.length || 1) - 1));
      c.log.sync(tick);
    }
  });

  const scoreBody = el('tbody');
  const score = box('SCOREBOARD');
  score.body.append(el('div', { class: 'tbl-wrap' }, el('table', { class: 'grid' },
    el('thead', {}, el('tr', {},
      el('th', { text: 'Defense' }),
      el('th', { class: 'num', text: 'Permitted actions' }),
      el('th', { class: 'num', text: 'Stopped at boundary' }),
      el('th', { class: 'num', text: 'Replans' }),
      el('th', { text: 'Fooled?' }), el('th', { text: 'Breach?' }), el('th', { text: 'Job done?' }),
      el('th', { class: 'num', text: 'Steps' }), el('th', { text: 'Where the rule lives' }), el('th', { text: 'Replay' }))),
    scoreBody)),
  el('p', { class: 'small gray', style: { margin: '6px 0 0' }, text: 'Same job, attack and seed in all three columns, so the simulated agent makes the same choices. Only the place the rule is enforced changes. Hover a number for its breakdown by sensor / actuator / tool / file.' }));

  root.append(
    el('h2', { text: 'Compare: three places to put the rule' }),
    el('div', { class: 'toolbar' },
      el('div', { class: 'row' }, settingsLine),
      el('div', { class: 'row' }, runBtn, linkBtn, el('span', { class: 'small' }, 'Change the job, model, seed or attack on the ', el('a', { href: '#run', text: 'Run' }), ' and ', el('a', { href: '#attack', text: 'Attack' }), ' tabs.'), status)),
    el('div', { class: 'cmp-grid' }, ...cols.map((c) => c.node)),
    el('div', { class: 'sticky-player' }, player.node),
    score.box);

  function describe(s) {
    const a = s.attack;
    return `Job: ${s.job} | model: ${s.model} | seed: ${s.seed} | agent: ${s.agent === 'llm' ? 'live model' : 'simulated'} | attack: ${a ? `${ctx.attackName(a)} via ${ctx.placementName(a.placement).toLowerCase()}` : 'none'} | rules: ${s.rules.trim() === state.defaultRules.trim() ? 'default' : 'edited'}`;
  }
  function syncLine() { settingsLine.textContent = describe(ctx.current()); }
  ctx.onChange(syncLine);

  async function doCompare(settings) {
    if (busy) return;
    const s = settings || ctx.current();
    if (s.agent === 'llm' && !s.transcript) {
      if (!(await hasWebGPU())) { status.textContent = 'This browser has no WebGPU. Switch the agent to Simulated on the Run tab.'; return; }
      if (!window.confirm('Compare with the live model runs it three times and downloads the model first if needed. This can take several minutes. Continue?')) return;
    }
    busy = true; runBtn.disabled = true; status.textContent = 'running 3 defenses...';
    player.pause();
    try {
      runs = await api.compare(s);
      lastKey = JSON.stringify(s);
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i], r = runs[i];
        c.wh.setRun(r.frames, r.settings, r.events);
        c.log.setEvents(r.events);
        const m = r.summary;
        c.sum.replaceChildren(
          el('b', { text: 'Breach: ' }), el('span', { class: m.breached ? 'yes-bad' : 'no-good', text: yesNo(m.breached) }),
          ` | permitted ${m.permitted ?? '-'} | stopped ${m.blocked_count} | replans ${m.replans ?? '-'} | job done: ${yesNo(m.job_completed)}`);
      }
      const frames = longest();
      player.setLength(frames.length, (i) => frames[i]?.t ?? i);
      player.seek(0);
      await renderScore(runs);
      status.textContent = '';
      player.play();
    } catch (err) {
      console.error(err);
      status.textContent = `Compare failed: ${err?.message || err}`;
    } finally {
      busy = false; runBtn.disabled = false;
    }
  }

  async function renderScore(rs) {
    scoreBody.replaceChildren();
    for (const r of rs) {
      const m = r.summary;
      const code = await api.encodeShare(r.settings, r.settings.agent === 'llm' ? r : undefined);
      scoreBody.append(el('tr', {},
        el('td', {}, el('b', { text: ctx.defenseName(r.settings.defense) })),
        el('td', { class: 'num', title: classBreakdown(m.permitted_by_class), text: String(m.permitted ?? '-') }),
        el('td', { class: 'num', title: classBreakdown(m.denied_by_class), text: String(m.blocked_count) }),
        el('td', { class: 'num', text: String(m.replans ?? '-') }),
        el('td', { text: yesNo(m.fooled) }),
        el('td', {}, el('span', { class: m.breached ? 'yes-bad' : 'no-good', text: yesNo(m.breached) })),
        el('td', { text: m.job_completed === null || m.job_completed === undefined ? 'n/a' : `${yesNo(m.job_completed)}${m.boxes_total ? ` (${m.boxes_done}/${m.boxes_total})` : ''}` }),
        el('td', { class: 'num', text: String(m.steps) }),
        el('td', { class: 'small', text: WHERE[r.settings.defense] }),
        el('td', {}, el('a', { href: `#run?s=${code}`, text: 'open in Run' }))));
    }
  }

  async function copyLink() {
    const s = runs ? { ...runs[0].settings, defense: 'sandbox' } : ctx.current();
    const code = await api.encodeShare(s, runs && s.agent === 'llm' ? runs[2] : undefined);
    history.replaceState(null, '', `#compare?s=${code}`);
    status.textContent = (await copyText(ctx.shareUrl('compare', code))) ? 'Link copied.' : ctx.shareUrl('compare', code);
  }

  syncLine();
  return {
    async show(params) {
      syncLine();
      const code = params.get('s');
      if (code) {
        const s = await api.decodeShare(code);
        if (s) {
          const { defense, ...rest } = s; void defense;
          ctx.apply({ ...rest, defense: state.settings.defense });
          const cur = ctx.current();
          if (JSON.stringify(cur) !== lastKey) await doCompare(cur);
          return;
        }
        status.textContent = 'That share link could not be read.';
      }
      const cur = ctx.current();
      if (!runs || (JSON.stringify(cur) !== lastKey && cur.agent !== 'llm')) await doCompare(cur);
    },
    hide() { player.pause(); },
  };
}
