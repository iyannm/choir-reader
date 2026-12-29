// The sounds: how one note is made. Used live and when a track is written to a file.
export const SOUNDS = { organ: 'Organ', choir: 'Choir', soft: 'Soft synth' };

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

export const releaseOf = (sound, part) => TONES[part === 'O' ? 'flutes' : sound].release;

export function startNote(kit, channel, sound, midi, t) {
  const { ctx } = kit, name = channel.part === 'O' ? 'flutes' : sound, tone = TONES[name];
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
