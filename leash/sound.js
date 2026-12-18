// Tiny WebAudio blips. Off by default; the choice is remembered on this device.

const KEY = 'leash.sound';
let on = false;
try { on = localStorage.getItem(KEY) === '1'; } catch { on = false; }
let ac = null;
const listeners = new Set();

export const soundOn = () => on;
export function setSound(v) {
  on = !!v;
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
  for (const f of listeners) f(on);
  if (on) sfx('blip');
}
export function onSoundChange(f) { listeners.add(f); }

function tone(freq, dur, { type = 'square', vol = 0.06, slide = 0, delay = 0 } = {}) {
  if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; } }
  const t0 = ac.currentTime + delay;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.linearRampToValueAtTime(freq + slide, t0 + dur);
  g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(ac.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}

export function sfx(name) {
  if (!on) return;
  if (name === 'blip') tone(660, 0.05, { vol: 0.04 });
  else if (name === 'deny') { tone(140, 0.16, { type: 'sawtooth', vol: 0.05 }); tone(110, 0.16, { type: 'sawtooth', vol: 0.05, delay: 0.09 }); }
  else if (name === 'breach') { tone(520, 0.18, { slide: 300 }); tone(820, 0.18, { slide: -300, delay: 0.18 }); tone(520, 0.18, { slide: 300, delay: 0.36 }); }
  else if (name === 'win') { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.12, { type: 'triangle', vol: 0.07, delay: i * 0.09 })); }
  else if (name === 'star') tone(988, 0.08, { type: 'triangle', vol: 0.06 });
}

export function soundButton() {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'icon-btn sound-btn';
  const render = () => {
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Sound on (click to mute)' : 'Sound off (click for sound)';
    b.setAttribute('aria-label', b.title);
    b.innerHTML = on
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path class="ln" d="M16 8.5c1.5 1.8 1.5 5.2 0 7M18.6 6c2.8 3.4 2.8 8.6 0 12"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path class="ln" d="M16.5 9.5l5 5M21.5 9.5l-5 5"/></svg>';
  };
  b.addEventListener('click', () => setSound(!on));
  onSoundChange(render);
  render();
  return b;
}
