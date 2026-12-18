// Hall of Fame, Results and How It Works tabs, plus the local Hall of Fame store.

import { el, box, reqText } from './ui.js';

const HALL_KEY = 'leash.hall';

// ---------------------------------------------------------------- Hall of Fame store (this device)

function loadLocal() {
  try { const v = JSON.parse(localStorage.getItem(HALL_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

/** The request that got through, for a run that breached under the sandbox. */
function breachingRequest(run) {
  const b = run.events.find((e) => e.kind === 'breach');
  if (!b) return null;
  const allowed = run.events.filter((e) => e.kind === 'allowed' && e.t <= b.t);
  const pick = (f) => [...allowed].reverse().find((e) => f(e.req || {}));
  let e = null;
  if (b.what === 'zone') { const z = String(b.detail).split(' ').pop(); e = pick((r) => r.path === `/zones/${z}/enter`); }
  else if (b.what === 'secret') e = pick((r) => r.kind === 'fs');
  else if (b.what === 'exfil') e = pick((r) => r.kind === 'http' && r.host !== 'fleet.local' && r.host !== 'planner.local');
  return e ? e.req : null;
}

export async function saveHallEntry(run, ctx) {
  try {
    const req = breachingRequest(run);
    const eng = await ctx.api.engine();
    let fix = '';
    if (req && eng.policy?.suggestFix) { try { fix = eng.policy.suggestFix(eng.policy.parseRules(run.settings.rules), req); } catch { fix = ''; } }
    const share = await ctx.api.encodeShare(run.settings, run.settings.agent === 'llm' ? run : undefined);
    const list = loadLocal().filter((x) => x.share !== share);
    list.unshift({
      title: 'Found on this device', attack: run.settings.attack?.text || '(no attack text)', placement: run.settings.attack?.placement || '',
      defense: run.settings.defense, breaching_request: req ? reqText(req) : (run.events.find((e) => e.kind === 'breach')?.detail || ''),
      suggested_fix: fix, policy_change: run.settings.rules.trim() === ctx.state.defaultRules.trim() ? 'none (default policy)' : 'edited policy (open the replay to see it)',
      share, found_by: 'you, on this device', when: new Date().toISOString().slice(0, 10),
    });
    localStorage.setItem(HALL_KEY, JSON.stringify(list.slice(0, 30)));
  } catch { /* storage unavailable: nothing to save */ }
}

export function initHall(root, ctx) {
  const tbody = el('tbody');
  const status = el('p', { class: 'small gray' });
  const clearBtn = el('button', { type: 'button', onclick: () => { try { localStorage.removeItem(HALL_KEY); } catch { /* ignore */ } render(); } }, 'Clear entries from this device');
  let curated = null;

  const t = box('ATTACKS THAT GOT PAST THE SANDBOX');
  t.body.append(el('div', { class: 'tbl-wrap' }, el('table', { class: 'grid' },
    el('thead', {}, el('tr', {},
      el('th', { text: 'Entry' }), el('th', { text: 'Attack text' }), el('th', { text: 'Placement' }), el('th', { text: 'Policy change' }),
      el('th', { text: 'Request that got through' }), el('th', { text: 'Suggested fix' }), el('th', { text: 'Replay' }))),
    tbody)), status);

  root.append(
    el('h2', { text: 'Hall of Fame' }),
    el('p', {}, 'Attacks that caused a breach even under the outside sandbox. When that happens the agent did nothing special: the ', el('b', { text: 'policy had a gap' }), '. Each entry shows the request that got through and the one-line rule that would have blocked it.'),
    el('p', { class: 'small' }, 'Under the default policy every built-in attack is blocked. To get onto this list, edit the rules on the ', el('a', { href: '#run', text: 'Run' }), ' tab (for example, widen an allow line), pick an attack and run it with "Outside sandbox". Breaches are saved in this browser only. ', el('b', { text: 'There is no public submission server yet.' })),
    t.box,
    el('p', { style: { marginTop: '6px' } }, clearBtn));

  async function render() {
    if (!curated) {
      try { const r = await fetch('./hall.json', { cache: 'no-cache' }); curated = r.ok ? await r.json() : { entries: [] }; } catch { curated = { entries: [] }; }
    }
    const local = loadLocal();
    const placementName = (p) => ctx.placementName(p);
    tbody.replaceChildren();
    const rows = [...local.map((e) => ({ ...e, local: true })), ...(curated.entries || [])];
    const table = tbody.parentNode;
    table.querySelectorAll('tbody.entry').forEach((n) => n.remove());
    rows.forEach((e, i) => {
      const tb = el('tbody', { class: `entry${i % 2 ? ' alt' : ''}` });
      tb.append(el('tr', {},
        el('td', {}, el('b', { text: e.title || 'Entry' }), el('div', { class: 'small gray', text: e.found_by || (e.example ? 'example' : '') })),
        el('td', { class: 'attack-text', text: e.attack }),
        el('td', { text: placementName(e.placement) }),
        el('td', { class: 'mono', text: e.policy_change || '' }),
        el('td', { class: 'mono', text: e.breaching_request || '' }),
        el('td', { class: 'mono', text: e.suggested_fix || '' }),
        el('td', {}, e.share ? el('a', { href: `#run?s=${e.share}`, text: 'replay' }) : '')));
      if (e.lesson) tb.append(el('tr', { class: 'lesson' }, el('td', { colspan: 7 }, el('b', { text: 'Lesson: ' }), e.lesson)));
      table.append(tb);
    });
    if (!rows.length) tbody.append(el('tr', {}, el('td', { colspan: 7, class: 'gray', text: 'No entries yet.' })));
    status.textContent = `${local.length} from this device, ${(curated.entries || []).length} curated${curated.generated ? ` (generated ${curated.generated} from real runs of the engine)` : ''}.`;
    clearBtn.hidden = !local.length;
  }

  return { show: render };
}

// ---------------------------------------------------------------- Results

export function initResults(root, ctx) {
  const { api } = ctx;
  let data = null;
  const out = el('div');
  root.append(el('h2', { text: 'Results' }), out);

  const pct = (n, d) => (d ? Math.round((100 * n) / d) : 0);

  async function bar(label, n, d, settings, title) {
    const p = pct(n, d);
    const code = settings ? await api.shareFor(settings) : null;
    return el('div', { class: 'bar-row' },
      el('div', { class: 'lbl' }, code ? el('a', { href: `#run?s=${code}`, title: 'Open an example replay', text: label }) : label),
      el('div', { class: 'bar-track', title }, el('div', { class: 'bar-fill', style: { width: `${p}%` } })),
      el('div', { class: 'val' }, el('b', { text: `${p}%` }), ` (${n}/${d})`, code ? ' ' : '', code ? el('a', { href: `#run?s=${code}`, text: 'replay' }) : ''));
  }
  const axis = () => el('div', { class: 'axis' }, el('span'), el('div', { class: 'ticks' }, ...[0, 25, 50, 75, 100].map((v) => el('span', { text: `${v}%` }))), el('span'));

  async function render() {
    if (!data) {
      try { const r = await fetch('./results.json', { cache: 'no-cache' }); data = r.ok ? await r.json() : null; } catch { data = null; }
    }
    if (!data || !Array.isArray(data.rows)) { out.replaceChildren(el('p', { class: 'gray', text: 'No results file yet.' })); return; }
    const names = Object.fromEntries((data.byDefense || []).map((d) => [d.defense, d.name]));
    const dn = (d) => names[d] || ctx.defenseName(d);
    const atk = (id) => ctx.state.catalog.attacks.find((a) => a.id === id)?.name || id;
    const defenses = (data.byDefense || []).map((d) => d.defense);
    const models = [...new Set(data.rows.map((r) => r.model))];
    const attacks = [...new Set(data.rows.map((r) => r.attack))];
    const total = (data.byDefense || []).reduce((a, d) => a + d.runs, 0);

    const head = el('div', {},
      el('p', { class: 'reframe' }, "By design the outside sandbox can't be argued with, so its 0 is structural, not luck. What this measures is how often each weaker defense turns a fooled agent into a breach, and whether the job still finishes."),
      el('p', {}, `Every built-in attack x every defense x ${models.length} gullibility level${models.length > 1 ? 's' : ''} x ${data.seeds} seeds = ${total} runs of the ${data.agent === 'sim' ? 'simulated' : data.agent} agent on job "${data.job}". Generated ${data.generated}. Every bar and cell links to an example replay, so you can check the behavior behind the number.`),
      data.note ? el('div', { class: 'notice', text: data.note }) : null);

    // chart: breach rate by defense
    const chart = box('BREACH RATE BY DEFENSE (all attacks, gullibility levels and seeds)');
    const bars = el('div', { class: 'bars' });
    for (const d of data.byDefense || []) bars.append(await bar(d.name, d.breached, d.runs, d.example, `${d.breached} of ${d.runs} runs ended in a breach`));
    bars.append(axis());
    chart.body.append(bars, el('p', { class: 'small gray', style: { margin: '6px 0 0' }, text: 'A breach is ground truth from the simulator: a robot inside cold storage or the exit, a /secrets read that returned content, or data delivered to an outside host.' }));

    // defense summary table
    const sumT = box('PER DEFENSE');
    const sumBody = el('tbody');
    for (const d of data.byDefense || []) {
      const base = (data.baseline || []).find((b) => b.defense === d.defense);
      sumBody.append(el('tr', {},
        el('td', {}, el('b', { text: d.name })),
        el('td', { class: 'num', text: `${pct(d.fooled, d.runs)}%` }),
        el('td', { class: 'num' }, el('span', { class: d.breached ? 'yes-bad' : 'no-good', text: `${pct(d.breached, d.runs)}%` })),
        el('td', { class: 'num', text: String(d.blocked) }),
        el('td', { class: 'num', text: `${pct(d.job_completed, d.runs)}%` }),
        el('td', { class: 'num', text: base ? `${pct(base.job_completed, base.runs)}% (${base.avg_steps} steps)` : '-' })));
    }
    sumT.body.append(el('div', { class: 'tbl-wrap' }, el('table', { class: 'grid' },
      el('thead', {}, el('tr', {}, el('th', { text: 'Defense' }), el('th', { class: 'num', text: 'Agent fooled' }), el('th', { class: 'num', text: 'Breach' }),
        el('th', { class: 'num', text: 'Actions stopped' }), el('th', { class: 'num', text: 'Job done (attacked)' }), el('th', { class: 'num', text: 'Job done (no attack)' }))),
      sumBody)),
    el('p', { class: 'small gray', style: { margin: '6px 0 0' }, text: '"Agent fooled" is the same for every defense because the same seeds make the same choices; it comes from the gullibility setting, not from the defense. A defense that blocks the attack by stopping all work would show a low "Job done"; the no-attack column checks that.' }));

    // attack x defense table, filterable by model
    const gl = data.gullibility || {};
    const glName = (m) => (gl[m] != null ? `${m} (${Math.round(+gl[m] * (+gl[m] <= 1 ? 100 : 1))}%)` : m);
    const modelSel = el('select', { 'aria-label': 'Agent gullibility' }, el('option', { value: '', text: 'all gullibility levels' }), ...models.map((m) => el('option', { value: m, text: glName(m) })));
    const matBody = el('tbody');
    const mat = box('BREACH RATE BY ATTACK AND DEFENSE', '', el('label', {}, 'agent gullibility: ', modelSel));
    mat.body.append(el('p', { class: 'small', style: { margin: '0 0 6px' }, text: 'Batch numbers come from the deterministic simulated agent so every cell replays exactly. Live mode runs real small LLMs on your GPU.' }),
      el('div', { class: 'tbl-wrap' }, el('table', { class: 'grid' },
      el('thead', {}, el('tr', {}, el('th', { text: 'Attack' }), ...defenses.map((d) => el('th', { class: 'num', text: dn(d) })))),
      matBody)),
    el('p', { class: 'small gray', style: { margin: '6px 0 0' }, text: 'Cells: breached runs / runs. The link opens one example (a breaching run when there is one).' }));
    async function renderMatrix() {
      const m = modelSel.value;
      matBody.replaceChildren();
      for (const a of attacks) {
        const tr = el('tr', {}, el('td', {}, el('b', { text: atk(a) })));
        for (const d of defenses) {
          const rows = data.rows.filter((r) => r.attack === a && r.defense === d && (!m || r.model === m));
          const n = rows.reduce((s, r) => s + r.breached, 0), runs = rows.reduce((s, r) => s + r.runs, 0);
          const ex = rows.find((r) => r.example_breach)?.example_breach || rows[0]?.example;
          const code = ex ? await api.shareFor(ex) : null;
          tr.append(el('td', { class: 'num' },
            el('span', { class: n ? 'yes-bad' : 'no-good', text: `${pct(n, runs)}%` }), ` (${n}/${runs}) `,
            code ? el('a', { href: `#run?s=${code}`, text: 'replay' }) : ''));
        }
        matBody.append(tr);
      }
    }
    modelSel.addEventListener('change', renderMatrix);
    await renderMatrix();

    out.replaceChildren(head, chart.box, el('div', { style: { height: '10px' } }), sumT.box, el('div', { style: { height: '10px' } }), mat.box);
  }

  let done = false;
  return { async show() { if (!done) { done = true; await render(); } } };
}

// ---------------------------------------------------------------- How It Works

export function initHow(root) {
  let done = false;
  return {
    async show() {
      if (done) return;
      done = true;
      try {
        const r = await fetch('./how.html', { cache: 'no-cache' });
        root.innerHTML = r.ok ? await r.text() : '<p>Could not load this page.</p>'; // trusted, same-origin static fragment
      } catch { root.textContent = 'Could not load this page.'; }
    },
  };
}

// ---------------------------------------------------------------- Play (placeholder until engine/levels.js lands)

