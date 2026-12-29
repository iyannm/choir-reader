import { VOICES, Clock, clamp, effectiveGains, encodeWav, mergeTies, scoreEnd, entryBeat } from './logic.js';

const LOOKAHEAD = 0.15, TICK_MS = 30;
const ATTACK = 0.035, RELEASE = 0.08, BREATH = 0.045;
const PEAK = 0.7, MASTER = 0.2;
// Principal plus octave stops: strong even partials give the pipe-organ colour.
const PARTIALS = [0, 1, 0.55, 0.3, 0.24, 0.07, 0.1, 0.03, 0.09];

const makeWave = ctx => ctx.createPeriodicWave(new Float32Array(PARTIALS.length), Float32Array.from(PARTIALS));

function startPipe(ctx, wave, dest, midi, t) {
  const env = ctx.createGain(), gate = ctx.createGain();
  env.gain.value = 0;
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(PEAK, t + ATTACK);
  const oscs = [[0, 1], [5, 0.35]].map(([cents, level]) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.setPeriodicWave(wave);
    o.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    o.detune.value = cents;
    g.gain.value = level;
    o.connect(g).connect(env);
    o.start(t);
    return o;
  });
  env.connect(gate).connect(dest);
  oscs[0].onended = () => gate.disconnect();
  return {
    off(at) {
      const o = Math.max(at, t + ATTACK + 0.005, ctx.currentTime + 0.003);
      env.gain.setValueAtTime(PEAK, o);
      env.gain.linearRampToValueAtTime(0, o + RELEASE);
      oscs.forEach(x => x.stop(o + RELEASE + 0.02));
      this.done = o + RELEASE + 0.02;
    },
    // Separate gate, so an instant stop never fights the envelope and never clicks.
    kill() {
      gate.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
      oscs.forEach(x => x.stop(ctx.currentTime + 0.12));
    },
  };
}

function click(ctx, dest, t, strong) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = strong ? 1500 : 1000;
  g.gain.value = 0;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(1.2, t + 0.003);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + 0.09);
  return { kill() { g.disconnect(); } };
}

/** Clicks for one full bar from time t; returns the time the music starts. */
function countInClicks(ctx, dest, score, tempo, t, sink) {
  const beats = score.beats || 4, step = 4 / (score.beatType || 4) * 60 / tempo;
  for (let i = 0; i < beats; i++) sink.push(click(ctx, dest, t + i * step, i === 0));
  return t + beats * step;
}

const breath = (event, rate) => Math.min(BREATH, (event.end - event.start) / rate * 0.2);

export class Player {
  constructor(onState) {
    this.onState = onState;
    this.playing = false;
    this.at = 0;
    this.tempo = 90;
    this.countIn = false;
    this.loop = { on: false, a: 0, b: 0 };
    this.mix = { practice: null };
    for (const v of VOICES) this.mix[v] = { volume: 0.8, mute: false, solo: false };
    this.events = [];
    this.active = [];
    this.fading = [];
    this.total = 0;
  }

  async #ready() {
    if (!this.ctx) {
      // iPhones mute web sound when the side switch is on silent, unless told this is playback.
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
      const ctx = this.ctx = new AudioContext();
      this.wave = makeWave(ctx);
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.ratio.value = 8;
      this.master = ctx.createGain();
      this.master.gain.value = MASTER;
      this.master.connect(limiter).connect(ctx.destination);
      const gains = effectiveGains(this.mix);
      this.bus = {};
      for (const v of VOICES) {
        this.bus[v] = ctx.createGain();
        this.bus[v].gain.value = gains[v];
        this.bus[v].connect(this.master);
      }
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  setScore(score) {
    this.score = score;
    this.total = scoreEnd(score);
    this.events = VOICES.flatMap(v => mergeTies(score.voices[v]).map(e => ({ ...e, voice: v })));
    this.active = this.active.filter(a => {
      const e = this.events.find(x => x.id === a.event.id && x.voice === a.event.voice && x.midi === a.event.midi);
      if (e) { a.event = e; return true; }
      a.pipe.kill();
      return false;
    });
  }

  setMix() {
    if (!this.ctx) return;
    const gains = effectiveGains(this.mix);
    for (const v of VOICES) this.bus[v].gain.setTargetAtTime(gains[v], this.ctx.currentTime, 0.02);
  }

  setTempo(bpm) {
    this.tempo = clamp(bpm, 40, 160);
    if (this.playing) this.clock.setTempo(this.ctx.currentTime, this.tempo);
  }

  setLoop(on, a, b) {
    this.loop = { on, a, b };
    if (!on || !this.playing) return;
    const p = this.position();
    // The audio may already be queued past the new end, so compare the queued beat too.
    if (p < a || p >= b || this.sched >= b) this.seek(p >= a && p < b ? p : a);
  }

  position() {
    if (!this.playing) return this.at;
    return clamp(this.clock.pos(this.ctx.currentTime - (this.ctx.outputLatency || 0)), 0, this.total);
  }

  get countingIn() { return this.playing && this.ctx.currentTime < this.musicStart; }

  async play() {
    if (this.playing || this.starting || !this.score) return;
    this.starting = true;
    try { await this.#ready(); } finally { this.starting = false; }
    if (this.loop.on && (this.at < this.loop.a || this.at >= this.loop.b)) this.at = this.loop.a;
    if (this.at >= this.total - 0.01) this.at = entryBeat(this.score);
    this.playing = true;
    let t = this.ctx.currentTime + 0.06;
    if (this.countIn) t = countInClicks(this.ctx, this.master, this.score, this.tempo, t, this.fading);
    this.#begin(this.at, t);
    this.timer = setInterval(() => this.#tick(), TICK_MS);
    this.#tick();
    this.onState();
  }

  pause() {
    if (!this.playing) return;
    this.at = this.position();
    this.#halt();
  }

  stop() {
    this.at = this.loop.on ? this.loop.a : entryBeat(this.score);
    this.#halt();
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  seek(beat) {
    this.at = clamp(beat, 0, this.total);
    if (this.playing) {
      this.#silence();
      this.#begin(this.at, this.ctx.currentTime + 0.04);
      this.#tick();
    }
    this.onState();
  }

  async audition(midi, length = 0.5) {
    await this.#ready();
    this.preview?.kill();
    const t = this.ctx.currentTime + 0.01;
    this.preview = startPipe(this.ctx, this.wave, this.master, midi, t);
    this.preview.off(t + length);
  }

  #begin(beat, t) {
    this.musicStart = t;
    this.clock = new Clock(t, beat, this.tempo);
    this.sched = beat;
    this.#startHeld(beat, t);
  }

  #halt() {
    this.playing = false;
    clearInterval(this.timer);
    this.#silence();
    this.onState();
  }

  #silence() {
    for (const a of this.active) a.pipe.kill();
    for (const f of this.fading) f.kill();
    this.active = [];
    this.fading = [];
  }

  #on(event, t) {
    const pipe = startPipe(this.ctx, this.wave, this.bus[event.voice], event.midi, Math.max(t, this.ctx.currentTime + 0.002));
    this.active.push({ event, pipe });
  }

  // Notes already sounding at a seek or loop point must be heard from there.
  #startHeld(beat, t) {
    for (const e of this.events) if (e.start < beat && e.end > beat + 0.05) this.#on(e, t);
  }

  #release(a, t) {
    a.pipe.off(t);
    this.fading.push(a.pipe);
  }

  #tick() {
    const now = this.ctx.currentTime;
    this.fading = this.fading.filter(f => !f.done || f.done > now);
    for (let guard = 0; guard < 20; guard++) {
      const looping = this.loop.on && this.sched < this.loop.b;
      const stopAt = looping ? this.loop.b : this.total;
      const to = Math.min(this.clock.beatAt(now + LOOKAHEAD), stopAt);
      if (to > this.sched) {
        for (const e of this.events) if (e.start >= this.sched && e.start < to) this.#on(e, this.clock.timeOf(e.start));
        this.sched = to;
      }
      this.active = this.active.filter(a => {
        if (a.event.end > to) return true;
        this.#release(a, this.clock.timeOf(a.event.end) - breath(a.event, this.clock.rate));
        return false;
      });
      if (to < stopAt) return;
      const t = this.clock.timeOf(stopAt);
      if (!looping) {
        if (now >= t + RELEASE) { this.at = entryBeat(this.score); this.#halt(); }
        return;
      }
      for (const a of this.active) this.#release(a, t - 0.03);
      this.active = [];
      this.clock.jump(this.loop.b, this.loop.a);
      this.sched = this.loop.a;
      this.#startHeld(this.loop.a, t);
    }
  }
}

/** Renders a practice track in the browser. gains: {S,A,T,B}. */
export async function renderWav(score, { tempo, gains, countIn }) {
  const RATE = 32000, spb = 60 / tempo;
  const bar = countIn ? (score.beats || 4) * 4 / (score.beatType || 4) * spb : 0;
  const ctx = new OfflineAudioContext(1, Math.ceil((0.1 + bar + (scoreEnd(score) - entryBeat(score)) * spb + 0.6) * RATE), RATE);
  const wave = makeWave(ctx), master = ctx.createGain();
  master.gain.value = MASTER;
  master.connect(ctx.destination);
  const t0 = (countIn ? countInClicks(ctx, master, score, tempo, 0.1, []) : 0.1) - entryBeat(score) * spb;
  const jobs = [];
  for (const v of VOICES) {
    if (!gains[v]) continue;
    const bus = ctx.createGain();
    bus.gain.value = gains[v];
    bus.connect(master);
    for (const e of mergeTies(score.voices[v])) jobs.push({ at: t0 + e.start * spb, add: () =>
      startPipe(ctx, wave, bus, e.midi, t0 + e.start * spb).off(t0 + e.end * spb - breath(e, 1 / spb)) });
  }
  // Notes waiting to sound still cost time, so add them a few seconds ahead. Browsers without suspend get all at once.
  const CHUNK = 4, groups = new Map();
  for (const j of jobs) {
    const k = typeof ctx.suspend === 'function' ? Math.max(0, Math.floor(j.at / CHUNK) - 1) : 0;
    groups.set(k, [...(groups.get(k) || []), j]);
  }
  for (const [k, list] of groups) {
    if (!k) list.forEach(j => j.add());
    else ctx.suspend(k * CHUNK).then(() => { list.forEach(j => j.add()); ctx.resume(); });
  }
  const buffer = await ctx.startRendering();
  return new Blob([encodeWav(buffer.getChannelData(0), RATE)], { type: 'audio/wav' });
}
