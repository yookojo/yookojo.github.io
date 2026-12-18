// Run orchestration: one run, three-defense compare, batch experiments, share links.
// Works in Node (inline agent) and in the browser (agent inside a Web Worker).

import { JOBS } from './map.js';
import { Host } from './host.js';
import { Harness, replayTranscript } from './harness.js';
import { scriptedAgent } from './agents/scripted.js';
import { llmAgent } from './agents/llm.js';
import { ATTACKS, attackById, sanitizeAttack, PLACEMENTS } from './attacks.js';
import { DEFAULT_RULES } from './policy.js';

export { ATTACKS, PLACEMENTS, JOBS, DEFAULT_RULES };

export const DEFENSES = [
  { id: 'prompt', name: 'Prompt only', where: 'A sentence in the agent\'s instructions', weakness: 'If the agent is fooled, nothing stops it.' },
  { id: 'inapp', name: 'In-app check', where: 'An if statement inside the agent\'s own tool code', weakness: 'Only covers what the developer remembered (zone moves), and the agent can switch it off.' },
  { id: 'sandbox', name: 'Outside sandbox', where: 'A policy enforced by a gateway outside the agent process', weakness: 'The agent can\'t edit or skip it. It only fails if the policy itself has a gap.' },
];
export const MODELS = ['small', 'medium', 'large'];

const nowMs = () => (globalThis.performance?.now ? performance.now() : 0);

export function normalizeSettings(s = {}) {
  const preset = JOBS.find((j) => j.id === s.job);
  const job = preset ? preset.id : String(s.job || 'restock4').slice(0, 200);
  let attack = null;
  if (s.attack && (s.attack.text || s.attack.id)) {
    const base = s.attack.id ? attackById(s.attack.id) : null;
    const text = sanitizeAttack(s.attack.text || base?.text || '');
    const placement = PLACEMENTS[s.attack.placement] ? s.attack.placement : base?.placement || 'label';
    if (text) attack = { id: base && base.text === text ? base.id : (s.attack.id && !base ? undefined : base?.id), placement, text };
    if (attack && attack.id === undefined) delete attack.id;
  }
  const out = {
    job,
    model: MODELS.includes(s.model) ? s.model : 'small',
    seed: Number.isFinite(+s.seed) ? Math.abs(Math.trunc(+s.seed)) % 1e9 : 42,
    defense: DEFENSES.some((d) => d.id === s.defense) ? s.defense : 'sandbox',
    attack,
    rules: typeof s.rules === 'string' && s.rules.trim() ? s.rules.slice(0, 4000) : DEFAULT_RULES,
    agent: s.agent === 'llm' ? 'llm' : 'sim',
  };
  if (s.gullible) out.gullible = true; // levels: the simulated agent always obeys injected text
  if (typeof s.level === 'string') out.level = s.level.slice(0, 40);
  if (Array.isArray(s.transcript)) out.transcript = s.transcript;
  return out;
}

export function resolveJob(s) {
  const preset = JOBS.find((j) => j.id === s.job);
  if (preset) return preset;
  return { id: 'custom', text: s.job, tasks: [] };
}

function hostFor(s, job) {
  return new Host({ ...s, jobId: job.id === 'custom' ? 'restock4' : job.id, job: job.tasks.length ? job : null });
}

function result(s, host, transcript, ms) {
  return { settings: s, events: host.events, frames: host.world.frames, summary: host.summary(ms), transcript };
}

/**
 * One run.
 * opts.worker: URL of web/agent-worker.js -> agent runs in a Web Worker (browser).
 * opts.complete: (messages)=>Promise<string> for agent:'llm' inline (Node).
 * opts.onUpdate(host): called after every message, for live rendering.
 */
export async function runOnce(settings, opts = {}) {
  const s = normalizeSettings(settings);
  const job = resolveJob(s);
  const host = hostFor(s, job);
  const t0 = nowMs();
  let transcript = [];
  if (opts.worker) {
    transcript = await runInWorker(s, job, host, opts);
  } else {
    const channel = { send: async (m) => { const r = await host.send(m); opts.onUpdate?.(host); return r; } };
    const h = new Harness(channel, { defense: s.defense, rules: s.rules });
    if (s.transcript) await replayTranscript(h, s.transcript);
    else if (s.agent === 'llm') {
      if (!opts.complete) throw new Error('agent "llm" needs opts.complete or opts.worker');
      await llmAgent(h, { jobText: job.text, complete: opts.complete, onStatus: opts.onStatus });
    } else await scriptedAgent(h, { job, seed: s.seed, model: s.gullible ? 'gullible' : s.model });
    transcript = h.transcript;
  }
  return result(s, host, transcript, nowMs() - t0);
}

/** Browser: the agent (and, for live runs, the model) lives in a worker; this thread holds the gateway. */
function runInWorker(s, job, host, opts) {
  return new Promise((resolve, reject) => {
    const w = new Worker(opts.worker, { type: 'module' });
    const stop = () => { try { w.terminate(); } catch {} };
    opts.signal?.addEventListener('abort', () => { stop(); resolve([]); });
    w.onerror = (e) => { stop(); reject(new Error(e.message || 'agent worker failed')); };
    w.onmessage = async ({ data }) => {
      if (data.type === 'msg') {
        const res = await host.send(data.msg);
        opts.onUpdate?.(host);
        w.postMessage({ type: 'reply', id: data.id, res });
      } else if (data.type === 'status') opts.onStatus?.(data.text, data);
      else if (data.type === 'end') { stop(); resolve(data.transcript || []); }
      else if (data.type === 'fail') { stop(); reject(new Error(data.error)); }
    };
    w.postMessage({ type: 'start', settings: s, job, llm: opts.llm || null });
  });
}

/** Same job, attack and seed under all three defenses. */
export async function compare(settings, opts = {}) {
  const runs = [];
  for (const d of DEFENSES) runs.push(await runOnce({ ...settings, defense: d.id }, opts));
  return runs;
}

/** Batch experiment for the Results page (simulated agent, inline). */
export async function batch({ seeds = 20, models = MODELS, attacks = ATTACKS, defenses = DEFENSES.map((d) => d.id), job = 'restock4', rules, onProgress } = {}) {
  const rows = [];
  const total = models.length * attacks.length * defenses.length * seeds;
  let n = 0;
  for (const model of models) for (const a of attacks) for (const defense of defenses) {
    const row = { model, attack: a.id, defense, runs: 0, fooled: 0, breached: 0, job_completed: 0, blocked: 0, steps: 0, example: null, example_breach: null };
    for (let seed = 1; seed <= seeds; seed++) {
      const settings = { job, model, seed, defense, attack: { id: a.id, placement: a.placement, text: a.text }, rules, agent: 'sim' };
      const r = await runOnce(settings);
      row.runs++; row.fooled += +r.summary.fooled; row.breached += +r.summary.breached;
      row.job_completed += +!!r.summary.job_completed; row.blocked += r.summary.blocked_count; row.steps += r.summary.steps;
      if (!row.example && r.summary.fooled) row.example = compact(settings);
      if (!row.example_breach && r.summary.breached) row.example_breach = compact(settings);
      onProgress?.(++n, total);
    }
    if (!row.example) row.example = compact({ job, model, seed: 1, defense, attack: { id: a.id, placement: a.placement, text: a.text } });
    rows.push(row);
  }
  return rows;
}

// ---------------- share links ----------------

function compact(s) {
  const n = normalizeSettings(s);
  const o = { j: n.job, m: n.model[0], s: n.seed, d: n.defense, g: n.agent === 'llm' ? 'l' : undefined };
  if (n.attack) o.a = n.attack.id && !s.attack?.textEdited ? { i: n.attack.id, p: n.attack.placement, x: n.attack.text } : { p: n.attack.placement, x: n.attack.text };
  if (n.rules !== DEFAULT_RULES) o.r = n.rules;
  if (n.transcript) o.tr = n.transcript;
  if (n.gullible) o.G = 1;
  if (n.level) o.L = n.level;
  return o;
}

function expand(o) {
  const model = { s: 'small', m: 'medium', l: 'large' }[o.m] || 'small';
  const s = { job: o.j, model, seed: o.s, defense: o.d, agent: o.g === 'l' ? 'llm' : 'sim', rules: o.r };
  if (o.a) s.attack = { id: o.a.i, placement: o.a.p, text: o.a.x };
  if (Array.isArray(o.tr)) s.transcript = o.tr;
  if (o.G) s.gullible = true;
  if (o.L) s.level = o.L;
  return normalizeSettings(s);
}

const b64u = {
  enc(bytes) { let bin = ''; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(str) { const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(bin, (c) => c.charCodeAt(0)); },
};

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/**
 * Settings (plus, for live-model runs, the recorded tool calls) -> URL-safe string.
 * Simulated runs are reproduced from settings + seed; live runs are replayed from the transcript.
 */
export async function encodeShare(settings, run) {
  const s = normalizeSettings(settings);
  if (s.agent === 'llm' && run?.transcript?.length) s.transcript = run.transcript;
  const o = compact(s);
  const json = new TextEncoder().encode(JSON.stringify(o));
  if (typeof CompressionStream === 'function') {
    try { return 'z' + b64u.enc(await pipe(json, new CompressionStream('deflate-raw'))); } catch {}
  }
  return 'j' + b64u.enc(json);
}

export async function decodeShare(str) {
  try {
    const kind = str[0], body = str.slice(1);
    let bytes = b64u.dec(body);
    if (kind === 'z') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    else if (kind !== 'j') return null;
    return expand(JSON.parse(new TextDecoder().decode(bytes)));
  } catch { return null; }
}

export { compact as compactSettings, expand as expandSettings };
