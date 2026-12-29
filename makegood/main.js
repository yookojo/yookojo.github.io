'use strict';
const $ = id => document.getElementById(id);
const usd = m => {
  const c = Math.round(Math.abs(m) / 1e4);
  return `${m < 0 ? '-' : ''}$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const change = m => m === 0 ? '0' : (m > 0 ? '+' : '-') + (Math.abs(m) / 1e6).toFixed(2);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const KEEP = 11;      // rows on screen
const REST = 150;     // stop on its own after this many clicks
const tape = $('tape');
let running = true, touched = false, clicks = 0, timer;

function explain(r) {
  const tr = el('tr', null, 'more'), td = el('td');
  td.colSpan = 3;
  if (r.entries.length) {
    for (const e of r.entries) {
      td.append('debit ', el('b', e.debit), ', credit ', el('b', e.credit), `, ${usd(e.amount)}`);
    }
  } else td.append(`no ledger entry: ${r.why}`);
  tr.append(td);
  return tr;
}

function addRow(r) {
  if (!r.why) { // the crash itself
    const tr = el('tr', null, 'down new'), td = el('td', r.what);
    td.colSpan = 3; tr.append(td); tape.prepend(tr);
    return;
  }
  const tr = el('tr', null, 'event new');
  const b = el('button', r.price ? `${r.what}, ${usd(r.price)}` : r.what, 'what');
  b.setAttribute('aria-expanded', 'false');
  const what = el('td'); what.append(b);
  const counter = el('td');
  counter.append(r.bad ? el('span', ` ${change(r.counter)} `, 'bad') : change(r.counter));
  tr.append(what, counter, el('td', change(r.ledger)));
  tr.addEventListener('click', () => {
    const open = b.getAttribute('aria-expanded') === 'true';
    b.setAttribute('aria-expanded', String(!open));
    if (open) tr.nextSibling.remove(); else { tr.after(explain(r)); setRunning(false); }
  });
  tape.prepend(tr);
}

function show(json) {
  const v = JSON.parse(json);
  v.rows.forEach(addRow);
  while (tape.rows.length > KEEP) tape.lastChild.remove();
  if (tape.lastChild && tape.lastChild.className === 'more') tape.lastChild.remove();
  $('t-correct').textContent = usd(v.correct);
  $('t-counter').textContent = usd(v.counter);
  $('t-ledger').textContent = usd(v.ledger);
  const gap = v.counter - v.correct;
  $('c-counter').className = gap ? 'off' : '';
  $('d-counter').textContent = gap ? `${usd(Math.abs(gap))} too ${gap > 0 ? 'much' : 'little'}` : 'correct';
  $('d-ledger').textContent = v.ledger === v.correct ? 'correct' : `off by ${usd(v.ledger - v.correct)}`;
  return v;
}

function setRunning(on) {
  running = on;
  $('pause').textContent = on ? 'pause' : 'go on';
  clearTimeout(timer);
  if (on) timer = setTimeout(tick, 1500);
}

function tick() {
  if (document.hidden) { timer = setTimeout(tick, 1500); return; }
  clicks++;
  // If nobody has pressed anything yet, show what a crash does.
  if (clicks === 3 && !touched) show(makegood.crash());
  else show(makegood.step());
  if (clicks % REST === 0) setRunning(false); else timer = setTimeout(tick, 1500);
}

async function start() {
  const go = new Go();
  const res = await fetch('makegood.wasm');
  if (!res.ok) throw new Error(res.status);
  const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), go.importObject);
  go.run(instance);
  tape.textContent = '';
  for (let i = 0; i < 5; i++) show(makegood.step());
  document.querySelectorAll('button:disabled').forEach(b => { b.disabled = false; });
  document.querySelectorAll('[data-do]').forEach(b => b.addEventListener('click', () => {
    touched = true;
    const v = show(makegood[b.dataset.do]());
    $('say').textContent = `Correct bill ${usd(v.correct)}. Simple counter ${usd(v.counter)}. Makegood ${usd(v.ledger)}.`;
    if (running) setRunning(true);
  }));
  $('pause').addEventListener('click', () => { touched = true; setRunning(!running); });
  $('run').addEventListener('click', disasters);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { show(makegood.crash()); setRunning(false); }
  else setRunning(true);
}

function disasters() {
  const out = $('ran'), btn = $('run');
  const total = 5000, step = 250, from = 1e6 + Math.floor(Math.random() * 1e9);
  let done = 0, bills = 0, crashes = 0;
  const began = performance.now();
  btn.disabled = true;
  (function part() {
    const r = makegood.test(from + done, step);
    if (r.error) { out.textContent = `found a wrong bill: ${r.error}`; btn.disabled = false; return; }
    done += step; bills += r.bills; crashes += r.crashes;
    if (done < total) { out.textContent = `${done.toLocaleString()} done`; setTimeout(part); return; }
    btn.disabled = false;
    out.textContent = `${bills.toLocaleString()} bills, ${crashes.toLocaleString()} crashes, 0 wrong, ${((performance.now() - began) / 1000).toFixed(1)}s`;
  })();
}

start().catch(() => { tape.textContent = ''; const tr = el('tr'), td = el('td', 'The demo needs WebAssembly and could not start here. The results below are from the real system.'); td.colSpan = 3; tr.append(td); tape.append(tr); });
