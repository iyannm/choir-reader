// The sounds: how one note is made. Used live and when a track is written to a file.
import { LOWEST, NOTES } from './notes.js';

export const SOUNDS = { organ: 'Organ', aah: 'Choir ah', ooh: 'Choir ooh', soft: 'Synth' };
// Played when a recorded note is not there, so the music never goes silent.
const BACKUP = { organ: 'organ', aah: 'choir', ooh: 'choir', soft: 'soft' };
const RECORDED = { organ: { attack: .012, release: .16 }, aah: { attack: .03, release: .2 }, ooh: { attack: .03, release: .2 } };
const ready = new Map(), coming = new Map();

/** Makes a recorded note endless: its loop end fades into what comes before its loop start. */
function endless(raw, [cents, gain, begin, length, alike]) {
  const rate = raw.sampleRate, n = raw.length, x = new Float32Array(n);
  for (let c = 0; c < raw.numberOfChannels; c++) {
    const d = raw.getChannelData(c);
    for (let i = 0; i < n; i++) x[i] += d[i] / raw.numberOfChannels;
  }
  const from = Math.round(.95 * rate), long = Math.round(length * rate), fade = Math.round(.3 * rate);
  for (let i = 0; i < fade; i++) {
    const b = i / fade, a = 1 - b, k = 1 / Math.sqrt(a * a + b * b + 2 * a * b * alike);   // even loudness through the fade
    x[from + long - fade + i] = (a * x[from + long - fade + i] + b * x[from - fade + i]) * k;
  }
  const buffer = new AudioBuffer({ length: from + long, numberOfChannels: 1, sampleRate: rate });
  buffer.copyToChannel(x.subarray(0, from + long), 0);
  return { buffer, from: from / rate, to: (from + long) / rate, begin, gain, speed: 2 ** (cents / 1200) };
}

async function fetchNote(set, midi, key) {
  try {
    const answer = await fetch(new URL(`sounds/${set}/${midi}.mp3`, import.meta.url));
    if (!answer.ok) throw new Error(answer.status);
    const raw = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await answer.arrayBuffer());
    ready.set(key, endless(raw, NOTES[set][midi - LOWEST]));
  } catch { coming.delete(key); }   // tried again next time
}

/** Gets recorded notes. Resolves when all are here, or after `patience` seconds. */
export function loadNotes(sound, midis, patience = 8) {
  const jobs = [...new Set(midis)].filter(m => NOTES[sound]?.[m - LOWEST]).map(m => {
    const key = `${sound}/${m}`;
    if (!coming.has(key)) coming.set(key, fetchNote(sound, m, key));
    return coming.get(key);
  });
  return Promise.race([Promise.all(jobs), new Promise(r => setTimeout(r, patience * 1000))]);
}

const ROMAN = [0, 1, .5, .34, .25, .2, .17, .14, .12, .11, .1, .09, .083, .077, .07, .066, .062, .058, .055, .052, .05, .047, .045, .043, .041];
const TONES = {
  // Principal plus octave stops: strong even partials give the pipe-organ colour.
  organ: { partials: [0, 1, 0.55, 0.3, 0.24, 0.07, 0.1, 0.03, 0.09], pipes: [[0, 1], [5, .35]], peak: .7, attack: .035, release: .08 },
  // The accompanying organ: rounder flute stops, so the voices stay clear above it.
  flutes: { partials: [0, 1, .34, .1, .16, .02, .03, 0, .05], pipes: [[-3, .8], [2, .5]], peak: .7, attack: .045, release: .12 },
  // Several singers a little apart, with vibrato. The vowel "ah" is shaped by the filters in the channel.
  choir: { partials: ROMAN, pipes: [[-10, .55], [0, .6], [11, .55]], peak: .62, attack: .12, release: .17, vibrato: 11 },
  soft: { partials: [0, 1, .18, .12, .03, .03], pipes: [[0, 1], [4, .4]], peak: .56, attack: .02, release: .14 },
};
// Vowel peaks of an "ah": [frequency, width, level].
const AH = {
  high: [[850, 5, 1], [1220, 7, .55], [2850, 10, .3], [3700, 11, .16]],
  low: [[660, 5, 1], [1080, 7, .5], [2550, 10, .3], [3150, 11, .2]],
};

export function makeKit(ctx) {
  const waves = {};
  for (const k in TONES) waves[k] = ctx.createPeriodicWave(new Float32Array(TONES[k].partials.length), Float32Array.from(TONES[k].partials));
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5.1;
  lfo.start();
  return { ctx, waves, lfo };
}

/** One part's way to the speakers. `gain` is its volume. */
export function makeChannel(kit, part, out) {
  const { ctx } = kit, gain = ctx.createGain(), ah = ctx.createGain();
  gain.connect(out);
  const body = ctx.createBiquadFilter(), under = ctx.createGain();
  body.type = 'lowpass';
  body.frequency.value = 480;
  const low = 'TB'.includes(part), lift = part === 'B' ? 2.4 : 1.9;   // as loud as the organ sound
  under.gain.value = .55 * lift;
  ah.connect(body).connect(under).connect(gain);
  for (const [hz, q, level] of AH[low ? 'low' : 'high']) {
    const f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = 'bandpass';
    f.frequency.value = hz;
    f.Q.value = q;
    g.gain.value = level * 2.1 * lift;
    ah.connect(f).connect(g).connect(gain);
  }
  return { gain, inputs: { choir: ah, organ: gain, soft: gain, flutes: gain }, part };
}

export const LONGEST_RELEASE = .2;

function startRecorded({ ctx }, channel, set, note, t) {
  const src = ctx.createBufferSource(), env = ctx.createGain(), gate = ctx.createGain(), { attack, release } = RECORDED[set];
  Object.assign(src, { buffer: note.buffer, loop: true, loopStart: note.from, loopEnd: note.to });
  src.playbackRate.value = note.speed;
  env.gain.value = 0;
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(note.gain, t + attack);
  src.connect(env).connect(gate).connect(channel.gain);
  src.start(t, note.begin);
  src.onended = () => gate.disconnect();
  return {
    off(at) {
      const o = Math.max(at, t + attack + .005, ctx.currentTime + .003);
      env.gain.setValueAtTime(note.gain, o);
      env.gain.linearRampToValueAtTime(0, o + release);
      src.stop(o + release + .02);
      this.done = o + release + .02;
    },
    kill() {
      gate.gain.setTargetAtTime(0, ctx.currentTime, .015);
      src.stop(ctx.currentTime + .12);
    },
  };
}

/** The organ part is always an organ; the voices use `sound`. */
export function startNote(kit, channel, sound, midi, t) {
  const set = channel.part === 'O' ? 'organ' : sound, note = ready.get(`${set}/${midi}`);
  if (note) return startRecorded(kit, channel, set, note, t);
  const { ctx } = kit, name = channel.part === 'O' ? 'flutes' : BACKUP[sound], tone = TONES[name];
  const env = ctx.createGain(), gate = ctx.createGain();
  env.gain.value = 0;
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(tone.peak, t + tone.attack);
  let sway = null;
  if (tone.vibrato) {   // comes in after the note has settled, like a singer
    sway = ctx.createGain();
    sway.gain.setValueAtTime(0, t);
    sway.gain.setValueAtTime(0, t + .18);
    sway.gain.linearRampToValueAtTime(tone.vibrato, t + .6);
    kit.lfo.connect(sway);
  }
  const oscs = tone.pipes.map(([cents, level]) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.setPeriodicWave(kit.waves[name]);
    o.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    o.detune.value = cents;
    g.gain.value = level;
    if (sway) { o.detune.automationRate = 'k-rate'; sway.connect(o.detune); }   // k-rate: far less work, same ear
    o.connect(g).connect(env);
    o.start(t);
    return o;
  });
  env.connect(gate).connect(channel.inputs[name]);
  oscs[0].onended = () => { gate.disconnect(); if (sway) { kit.lfo.disconnect(sway); sway.disconnect(); } };
  return {
    off(at) {
      const o = Math.max(at, t + tone.attack + .005, ctx.currentTime + .003);
      env.gain.setValueAtTime(tone.peak, o);
      env.gain.linearRampToValueAtTime(0, o + tone.release);
      oscs.forEach(x => x.stop(o + tone.release + .02));
      this.done = o + tone.release + .02;
    },
    // Separate gate, so an instant stop never fights the envelope and never clicks.
    kill() {
      gate.gain.setTargetAtTime(0, ctx.currentTime, .015);
      oscs.forEach(x => x.stop(ctx.currentTime + .12));
    },
  };
}
