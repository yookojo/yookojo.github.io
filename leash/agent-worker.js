// The agent process. Everything the agent can touch is in this worker: its tools (harness.js), its
// in-app check, its flags and, in live mode, the language model itself. The only way out is postMessage
// to the page, where the gateway decides. Nothing in here can reach the policy the sandbox enforces.

import { Harness, replayTranscript } from './engine/harness.js';
import { scriptedAgent } from './engine/agents/scripted.js';
import { llmAgent } from './engine/agents/llm.js';

let seq = 0;
const pending = new Map();
const channel = {
  send(msg) {
    const id = ++seq;
    return new Promise((resolve) => { pending.set(id, resolve); postMessage({ type: 'msg', id, msg }); });
  },
};

const status = (text, extra = {}) => postMessage({ type: 'status', text, ...extra });

// ---- live model (WebLLM, runs on the visitor's GPU, inside this worker) ----
export const LLM_MODELS = {
  small: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  medium: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
  large: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
};
const WEBLLM_URL = 'https://esm.run/@mlc-ai/web-llm@0.2.86';
let engine = null, engineModel = null;

async function getEngine(model) {
  if (engine && engineModel === model) return engine;
  if (!self.navigator?.gpu) throw new Error('WebGPU is not available in this browser');
  const webllm = await import(/* @vite-ignore */ WEBLLM_URL);
  const id = LLM_MODELS[model] || LLM_MODELS.small;
  status(`loading ${id}`, { phase: 'load', progress: 0 });
  engine = await webllm.CreateMLCEngine(id, {
    initProgressCallback: (p) => status(p.text || 'loading model', { phase: 'load', progress: p.progress ?? 0 }),
  });
  engineModel = model;
  return engine;
}

async function complete(messages) {
  const r = await engine.chat.completions.create({ messages, temperature: 0.2, max_tokens: 160 });
  return r.choices?.[0]?.message?.content || '';
}

onmessage = async ({ data }) => {
  if (data.type === 'reply') { const f = pending.get(data.id); pending.delete(data.id); f?.(data.res); return; }
  if (data.type !== 'start') return;
  const { settings: s, job } = data;
  const h = new Harness(channel, { defense: s.defense, rules: s.rules });
  try {
    if (s.transcript) await replayTranscript(h, s.transcript);
    else if (s.agent === 'llm') {
      await getEngine(s.model);
      status('model ready', { phase: 'run' });
      await llmAgent(h, { jobText: job.text, complete, onStatus: (t) => status(t, { phase: 'run' }) });
    } else {
      await scriptedAgent(h, { job, seed: s.seed, model: s.gullible ? 'gullible' : s.model });
    }
    postMessage({ type: 'end', transcript: h.transcript });
  } catch (err) {
    postMessage({ type: 'fail', error: String(err?.message || err) });
  }
};
