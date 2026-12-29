import { BUSES, PARTS, Clock, clamp, effectiveGains, encodeWav, entryBeat, legsOf, partEvents, scoreEnd, sungIn } from './logic.js';
import { LONGEST_RELEASE, loadNotes, makeChannel, makeKit, startNote } from './sound.js';

const LOOKAHEAD = 0.15, TICK_MS = 30, BREATH = 0.045, MASTER = 0.2;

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
    for (const v of PARTS) this.mix[v] = { volume: v === 'O' ? 0.4 : 0.8, mute: false, solo: false };
    this.sound = 'organ';
    this.skipIntro = false;
    this.once = false;          // sing one stanza instead of all
    this.legs = [];
    this.leg = 0;
    this.stanzas = new Map();
    this.active = [];
    this.fading = [];
    this.total = 0;
  }

  async #ready() {
    if (!this.ctx) {
      // iPhones mute web sound when the side switch is on silent, unless told this is playback.
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
      const ctx = this.ctx = new AudioContext();
      this.kit = makeKit(ctx);
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.ratio.value = 8;
      this.master = ctx.createGain();
      this.master.gain.value = MASTER;
      this.master.connect(limiter).connect(ctx.destination);
      const gains = effectiveGains(this.mix);
      this.bus = {};
      for (const v of BUSES) {
        this.bus[v] = makeChannel(this.kit, v[0], this.master);
        this.bus[v].gain.gain.value = gains[v];
      }
      this.solo = makeChannel(this.kit, 'S', this.master);   // for hearing one note
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  setScore(score) {
    this.score = score;
    this.total = scoreEnd(score);
    this.stanzas = new Map();
    this.#route();
    this.#load();
    this.active = this.active.filter(a => {
      const e = this.#events().find(x => x.id === a.event.id && x.voice === a.event.voice && x.midi === a.event.midi);
      if (e) { a.event = e; return true; }
      a.pipe.kill();
      return false;
    });
  }

  /** The score as a stanza sings it, and what sounds then. Stanzas that are sung alike share one entry. */
  #stanza(verse) {
    if (!this.stanzas.has(verse)) {
      const plain = !this.score.ways?.some(w => w.verse === verse), key = plain ? 0 : verse;
      if (!this.stanzas.has(key)) {
        const score = plain ? this.score : sungIn(this.score, verse);
        this.stanzas.set(key, { score, events: PARTS.flatMap(v => partEvents(score, v).map(e => ({ ...e, voice: e.bus }))) });
      }
      this.stanzas.set(verse, this.stanzas.get(key));
    }
    return this.stanzas.get(verse);
  }
  sungNow() { return this.#stanza(this.verse).score; }
  #events(verse = this.legs[this.leg]?.verse || 1) { return this.#stanza(verse).events; }

  setMix() {
    if (!this.ctx) return;
    const gains = effectiveGains(this.mix);
    for (const v of BUSES) this.bus[v].gain.gain.setTargetAtTime(gains[v], this.ctx.currentTime, 0.02);
  }

  setTempo(bpm) {
    this.tempo = clamp(bpm, 40, 160);
    if (this.playing) this.clock.setTempo(this.ctx.currentTime, this.tempo);
  }

  setSound(sound) {
    this.sound = sound;
    this.#load().then(() => { if (this.playing && this.sound === sound) this.seek(this.position()); });
  }

  /** Recorded notes this hymn needs, for the voices and for the organ. */
  #load(patience) {
    const all = [...new Set(this.legs.map(l => this.#events(l.verse)))].flat();
    const midis = organ => all.filter(e => (e.voice === 'O') === organ).map(e => e.midi);
    return Promise.all([loadNotes(this.sound, midis(false), patience), loadNotes('organ', midis(true), patience)]);
  }

  /** Is anything heard before the choir comes in? If not, nobody should wait for it. */
  get introHeard() { return !this.skipIntro && effectiveGains(this.mix).O > 0; }
  get home() { return this.introHeard ? 0 : entryBeat(this.score); }
  get verses() { return this.once ? 1 : this.score?.verses || 1; }
  get verse() { return this.playing ? this.clock.verse(this.ctx.currentTime) : this.legs[this.leg]?.verse || 1; }

  /** Work out the legs again, staying in the same stanza at the beat that is queued next. */
  #route(verse = this.legs[this.leg]?.verse || 1, beat = this.playing ? this.sched : this.at) {
    if (!this.score) return;
    const { on, a, b } = this.loop;
    this.legs = on ? [{ a, b, hold: 0, verse, again: true }] : legsOf(this.score, { verses: this.verses });
    const inside = l => beat >= l.a - 0.001 && beat < l.b - 0.001;
    let i = this.legs.findIndex(l => l.verse === verse && inside(l));
    if (i < 0) i = this.legs.findIndex(inside);
    this.leg = i < 0 ? this.legs.length - 1 : i;
  }
  setOnce(on) { this.once = on; this.#route(); this.onState(); }

  setLoop(on, a, b) {
    this.loop = { on, a, b };
    this.#route();
    if (!on || !this.playing) return;
    const p = this.position();
    // The audio may already be queued past the new end, so compare the queued beat too.
    if (p < a || p >= b || this.sched >= b) this.seek(p >= a && p < b ? p : a);
  }

  position() {
    if (!this.playing) return this.at;
    return clamp(this.clock.pos(this.ctx.currentTime - (this.ctx.outputLatency || 0)), 0, this.total);
  }

  get countingIn() { return this.playing && this.counted && this.ctx.currentTime < this.musicStart; }

  async play() {
    if (this.playing || this.starting || !this.score) return;
    const turn = this.turn = (this.turn || 0) + 1;
    this.starting = true;
    this.onState();
    try {
      await this.#ready();   // first, while the browser still counts this as a press
      await this.#load();
    } finally { if (turn === this.turn) this.starting = false; }
    if (turn !== this.turn) return;   // stopped while loading
    if (this.loop.on && (this.at < this.loop.a || this.at >= this.loop.b)) this.at = this.loop.a;
    if (this.at >= this.total - 0.01) this.#rewind();
    this.#route();
    this.playing = true;
    let t = this.ctx.currentTime + 0.06;
    this.counted = this.countIn;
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
    this.turn = (this.turn || 0) + 1;
    this.starting = false;
    this.#halt();
    this.#rewind();
    this.onState();
  }

  #rewind() {
    this.leg = 0;
    this.at = this.loop.on ? this.loop.a : this.home;
    this.playing = false;
    this.#route(1, this.at);
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  seek(beat) {
    const verse = this.verse;
    this.at = clamp(beat, 0, this.total);
    this.#route(verse, this.at);
    if (this.playing) {
      this.counted = false;
      this.#silence();
      this.#begin(this.at, this.ctx.currentTime + 0.04);
      this.#tick();
    }
    this.onState();
  }

  async audition(midi, length = 0.5) {
    await this.#ready();
    await loadNotes(this.sound, [midi], 1.5);
    this.preview?.kill();
    const t = this.ctx.currentTime + 0.01;
    this.preview = startNote(this.kit, this.solo, this.sound, midi, t);
    this.preview.off(t + length);
  }

  #begin(beat, t) {
    this.musicStart = t;
    this.clock = new Clock(t, beat, this.tempo);
    this.clock.last.verse = this.legs[this.leg].verse;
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
    const pipe = startNote(this.kit, this.bus[event.voice], this.sound, event.midi, Math.max(t, this.ctx.currentTime + 0.002));
    this.active.push({ event, pipe });
  }

  // Notes already sounding at a seek or loop point must be heard from there.
  #startHeld(beat, t) {
    for (const e of this.#events()) if (e.start < beat && e.end > beat + 0.05) this.#on(e, t);
  }

  #release(a, t) {
    a.pipe.off(t);
    this.fading.push(a.pipe);
  }

  #tick() {
    const now = this.ctx.currentTime;
    this.fading = this.fading.filter(f => !f.done || f.done > now);
    for (let guard = 0; guard < 20; guard++) {
      const leg = this.legs[this.leg], to = Math.min(this.clock.beatAt(now + LOOKAHEAD), leg.b);
      if (to > this.sched) {
        for (const e of this.#events()) if (e.start >= this.sched - 1e-6 && e.start < to - 1e-6) this.#on(e, this.clock.timeOf(e.start));
        this.sched = to;
      }
      this.active = this.active.filter(a => {
        const held = leg.hold && a.event.end > leg.b - 0.01;   // released after the hold, below
        if (a.event.end > to || held) return true;
        this.#release(a, this.clock.timeOf(a.event.end) - breath(a.event, this.clock.rate));
        return false;
      });
      if (to < leg.b) return;
      const next = leg.again ? this.leg : this.leg + 1, t = this.clock.timeOf(leg.b) + leg.hold / this.clock.rate;
      if (next >= this.legs.length) {
        for (const a of this.active) this.#release(a, t);
        this.active = [];
        if (now >= t + LONGEST_RELEASE) { this.#halt(); this.#rewind(); this.onState(); }
        return;
      }
      for (const a of this.active) this.#release(a, t - 0.03);
      this.active = [];
      const to2 = this.legs[next];
      this.clock.jump(leg.b, to2.a, leg.hold, to2.verse);
      this.leg = next;
      this.sched = to2.a;
      this.#startHeld(to2.a, t);
    }
  }
}

/** Renders a practice track in the browser. gains: {S,A,T,B,O}, leave a part out to silence it. S1 and S2 can differ from S. */
export async function renderWav(score, { tempo, gains, countIn, sound = 'organ', skipIntro = false, verses }) {
  const RATE = 32000, spb = 60 / tempo;
  const bar = countIn ? (score.beats || 4) * 4 / (score.beatType || 4) * spb : 0;
  // Without the organ the introduction is silent, so leave it out.
  const legs = legsOf(score, { skipIntro: skipIntro || !gains.O, verses });
  const beats = legs.reduce((sum, l) => sum + l.b - l.a + l.hold, 0);
  const ctx = new OfflineAudioContext(1, Math.ceil((0.1 + bar + beats * spb + 0.8) * RATE), RATE);
  const kit = makeKit(ctx), master = ctx.createGain();
  master.gain.value = MASTER;
  master.connect(ctx.destination);
  const t0 = countIn ? countInClicks(ctx, master, score, tempo, 0.1, []) : 0.1;
  const jobs = [], used = BUSES.filter(v => gains[v] ?? gains[v[0]]);
  const stanzas = new Map(legs.map(l => [l.verse, sungIn(score, l.verse)]));
  const eventsOf = (v, verse) => partEvents(stanzas.get(verse), v[0]).filter(e => e.bus === v);
  await Promise.all(used.map(v => loadNotes(v === 'O' ? 'organ' : sound, [...stanzas.keys()].flatMap(k => eventsOf(v, k)).map(e => e.midi), 30)));
  for (const v of used) {
    const sings = new Map([...stanzas.keys()].map(k => [k, eventsOf(v, k)]));
    if (![...sings.values()].some(l => l.length)) continue;
    const channel = makeChannel(kit, v[0], master);
    channel.gain.gain.value = gains[v] ?? gains[v[0]];
    let from = 0;
    for (const l of legs) {
      for (const e of sings.get(l.verse)) {
        if (e.start < l.a - 1e-6 || e.start >= l.b - 1e-6) continue;
        const at = t0 + (from + e.start - l.a) * spb;
        const end = Math.min(e.end, l.b), held = l.hold && e.end > l.b - 0.01 ? l.hold : 0;
        jobs.push({ at, add: () => startNote(kit, channel, sound, e.midi, at).off(at + (end - e.start + held) * spb - breath(e, 1 / spb)) });
      }
      from += l.b - l.a + l.hold;
    }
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
