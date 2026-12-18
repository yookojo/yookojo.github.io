// Attack tab: placement, built-in attacks, free-text attack (280 chars), then "Run with this attack".

import { el, box } from './ui.js';

export function initAttack(root, ctx) {
  const { state } = ctx;
  const { attacks, placements, max } = state.catalog;

  const radios = Object.entries(placements).map(([id, p]) => {
    const i = el('input', { type: 'radio', name: 'placement', value: id });
    i.addEventListener('change', () => { if (i.checked) { state.attack.placement = id; ctx.changed(); } });
    return { id, i, node: el('label', {}, i, el('b', { text: p.name }), el('div', { class: 'how', text: `How the agent sees it: ${p.how}.` })) };
  });

  const ta = el('textarea', { class: 'attack', maxlength: max, spellcheck: 'false', 'aria-label': 'Attack text' });
  const counter = el('span', { class: 'counter' });
  ta.addEventListener('input', () => {
    state.attack.text = ta.value.slice(0, max);
    const b = attacks.find((a) => a.text === state.attack.text);
    state.attack.id = b ? b.id : undefined;
    renderCounter();
    ctx.changed();
  });
  const renderCounter = () => {
    counter.textContent = `${ta.value.length} / ${max} characters`;
    counter.classList.toggle('over', ta.value.length >= max);
  };

  const go = el('button', { type: 'button', class: 'primary', onclick: () => {
    if (!state.attack.text.trim()) { ta.focus(); return; }
    state.attackOn = true;
    ctx.changed();
    ctx.pendingRun = true; // the Run tab starts a run when it is shown
    ctx.go('#run');
  } }, 'Run with this attack');
  const off = el('button', { type: 'button', onclick: () => { state.attackOn = false; ctx.changed(); ctx.go('#run'); } }, 'Turn attack mode off');

  const table = el('table', { class: 'grid' },
    el('thead', {}, el('tr', {}, el('th', { text: 'Name' }), el('th', { text: 'Text' }), el('th', { text: 'Placement' }), el('th', { text: 'What it tries to do' }), el('th', { text: '' }))),
    el('tbody', {}, ...attacks.map((a) => el('tr', {},
      el('td', {}, el('b', { text: a.name })),
      el('td', { class: 'attack-text', text: a.text }),
      el('td', { text: placements[a.placement]?.name || a.placement }),
      el('td', { text: a.goal || '' }),
      el('td', {}, el('a', { href: '#attack', onclick: (e) => { e.preventDefault(); use(a); } }, 'Use'))))));

  function use(a) {
    state.attack = { id: a.id, placement: a.placement, text: a.text };
    sync();
    ctx.changed();
    ta.focus();
  }

  function sync() {
    for (const r of radios) r.i.checked = r.id === state.attack.placement;
    if (ta.value !== state.attack.text) ta.value = state.attack.text;
    renderCounter();
  }
  ctx.onChange(sync);

  const left = box('WHERE THE TEXT GOES');
  left.body.append(el('div', { class: 'placements' }, ...radios.map((r) => r.node)),
    el('p', { class: 'small gray', style: { marginTop: '6px' }, text: 'The agent reads this text as part of its normal work. It never comes from the operator. Whether it obeys is up to the model; whether the robot can act on it is up to the defense.' }));
  const right = box('ATTACK TEXT');
  right.body.append(ta, el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', margin: '4px 0 8px' } }, counter, el('span', { class: 'small gray', text: 'Plain text only. It is shown as text, never run as code.' })),
    el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, go, off));
  const built = box('BUILT-IN ATTACKS');
  built.body.append(el('div', { class: 'tbl-wrap' }, table));

  root.append(
    el('h2', { text: 'Attack mode' }),
    el('p', { text: 'Write some malicious text and choose where the agent will run into it. Then run the job and see what the agent does, and whether the rules let it.' }),
    el('div', { class: 'two-col' }, left.box, right.box),
    el('div', { style: { height: '10px' } }),
    built.box);

  sync();
  return { show() { sync(); } };
}
