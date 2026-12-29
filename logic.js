// Pure score, timing and editing logic. No DOM and no audio here, so it can be tested in Node.

export const VOICES = ['S', 'A', 'T', 'B'];
export const PARTS = [...VOICES, 'O'];   // O is the organ
export const VOICE_NAMES = { S: 'Soprano', A: 'Alto', T: 'Tenor', B: 'Bass' };
const EPS = 0.02;

export const noteEnd = n => n.start + n.dur;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = v => Math.round(v * 1e6) / 1e6;

const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export function noteName(midi, fifths = 0) {
  const pc = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  if (fifths >= 6 && pc === 5) return 'E♯' + oct;
  if (fifths >= 7 && pc === 0) return 'B♯' + (oct - 1);
  if (fifths <= -6 && pc === 11) return 'C♭' + (oct + 1);
  if (fifths <= -7 && pc === 4) return 'F♭' + oct;
  return (fifths < 0 ? FLAT : SHARP)[pc] + oct;
}

export function scoreEnd(score) {
  let end = 0;
  for (const m of score.measures) end = Math.max(end, m.start + m.length);
  for (const v of VOICES) for (const n of score.voices[v]) end = Math.max(end, noteEnd(n));
  for (const n of score.organ || []) end = Math.max(end, noteEnd(n));
  return end;
}

export function measureAt(score, beat) {
  const ms = score.measures;
  for (let i = ms.length - 1; i >= 0; i--) if (beat >= ms[i].start - 1e-6) return i;
  return 0;
}

/** What a voice sings: its notes after the organ introduction. */
export const sungNotes = (score, v) => score.intro > 0 ? score.voices[v].filter(n => n.start >= score.intro - EPS) : score.voices[v];

/** Start of the bar where the choir comes in. */
export function entryBeat(score) {
  if (!score) return 0;
  const first = Math.min(...VOICES.map(v => sungNotes(score, v)[0]?.start ?? Infinity));
  return Number.isFinite(first) ? score.measures[measureAt(score, first)].start : 0;
}

export function normalizeScore(score) {
  score.voices ||= {};
  for (const v of VOICES) (score.voices[v] ||= []).sort((a, b) => a.start - b.start);
  score.measures ||= [];
  score.warnings ||= [];
  score.intro ||= 0;
  score.verses ||= 1;
  if (!(score.tempo > 0)) score.tempo = 90;
  if (!score.measures.length) {
    const length = (score.beats || 4) * 4 / (score.beatType || 4);
    const end = scoreEnd(score) || length;
    for (let s = 0; s < end; s += length) score.measures.push({ start: s, length });
  }
  return score;
}

const joins = (prev, n) => !!prev && n.tie && prev.midi === n.midi && Math.abs(noteEnd(prev) - n.start) < EPS;

/** Tied notes become one sounding event. */
export function mergeTies(notes) {
  const out = [];
  let prev = null;
  for (const n of [...notes].sort((a, b) => a.start - b.start)) {
    if (joins(prev, n)) out[out.length - 1].end = noteEnd(n);
    else out.push({ id: n.id, start: n.start, end: noteEnd(n), midi: n.midi });
    prev = n;
  }
  return out;
}

/** Organ events: its printed notes, or the four voices when the page has no organ staff. */
export function organEvents(score) {
  const all = score.organ ? score.organ.map(n => ({ start: n.start, end: noteEnd(n), midi: n.midi }))
    : VOICES.flatMap(v => mergeTies(score.voices[v]));
  const last = new Map(), out = [];
  for (const e of all.sort((a, b) => a.start - b.start || a.midi - b.midi || b.end - a.end)) {
    const old = last.get(e.midi);
    if (old && Math.abs(old.start - e.start) < EPS) continue;   // two voices on one key: it sounds once
    if (old && old.end > e.start) old.end = e.start;
    const n = { ...e, id: `o${out.length}` };
    last.set(e.midi, n);
    out.push(n);
  }
  return out;
}

export const partEvents = (score, part) => part === 'O' ? organEvents(score) : mergeTies(sungNotes(score, part));

/** Extra beats on the very last note: half its length again, one beat at least. */
export function lastHold(score) {
  const end = scoreEnd(score), last = PARTS.flatMap(p => partEvents(score, p)).filter(e => e.end > end - EPS);
  return last.length ? Math.max(1, Math.max(...last.map(e => e.end - e.start)) / 2) : 0;
}

/**
 * The road through the song: introduction, then stanza and refrain once per stanza.
 * Each leg plays from beat a to beat b, then holds its last notes for `hold` extra beats.
 */
export function legsOf(score, { skipIntro = false, verses = score.verses || 1 } = {}) {
  const end = scoreEnd(score), entry = entryBeat(score), again = Math.max(score.intro || 0, entry), legs = [];
  const holds = (score.holds || []).filter(h => h.beat > 0 && h.beat < end).sort((x, y) => x.beat - y.beat);
  for (let verse = 1; verse <= verses; verse++) {
    let a = verse === 1 && !skipIntro ? 0 : again;
    for (const h of holds) if (h.beat > a) { legs.push({ a, b: h.beat, hold: h.extra, verse }); a = h.beat; }
    legs.push({ a, b: end, hold: verse === verses ? lastHold(score) : 0, verse });
  }
  return legs;
}

/** Final gain per voice from volume, mute, solo and practice mode. */
export function effectiveGains(mix) {
  const parts = PARTS.filter(v => mix[v]), anySolo = parts.some(v => mix[v].solo);
  const out = {};
  for (const v of parts) {
    const m = mix[v];
    let g = m.mute || (anySolo && !m.solo) ? 0 : m.volume;
    if (mix.practice) g *= mix.practice === v ? 1 : 0.2;
    out[v] = g;
  }
  return out;
}

/** Maps audio time to beats. Loop jumps queue a new segment that may start in the future. */
export class Clock {
  constructor(time, beat, bpm) {
    this.segs = [{ t: time, b: beat }];
    this.rate = bpm / 60;
  }
  get last() { return this.segs[this.segs.length - 1]; }
  #index(now) {
    for (let i = this.segs.length - 1; i > 0; i--) if (this.segs[i].t <= now) return i;
    return 0;
  }
  /** Position heard at `now`. */
  pos(now) {
    const s = this.segs[this.#index(now)];
    return Math.min(s.end ?? Infinity, s.b + Math.max(0, now - s.t) * this.rate);
  }
  verse(now) { return this.segs[this.#index(now)].verse || 1; }
  /** Beat in the newest segment; used for scheduling ahead. */
  beatAt(time) { return this.last.b + (time - this.last.t) * this.rate; }
  timeOf(beat) { return this.last.t + (beat - this.last.b) / this.rate; }
  /** From beat `from` go on at beat `to`, after waiting `gap` beats. */
  jump(from, to, gap = 0, verse = 1) {
    const t = this.timeOf(from) + gap / this.rate;
    this.last.end = from;
    this.segs.push({ t, b: to, gap, verse });
    if (this.segs.length > 6) this.segs.shift();
  }
  setTempo(now, bpm) {
    const i = this.#index(now);
    const cur = this.segs[i];
    const anchored = now < cur.t ? cur : { ...cur, t: now, b: this.pos(now) };
    this.rate = bpm / 60;
    const segs = [anchored];
    for (const s of this.segs.slice(i + 1)) {
      const p = segs[segs.length - 1];
      segs.push({ ...s, t: p.t + (p.end - p.b + (s.gap || 0)) / this.rate });
    }
    this.segs = segs;
  }
}

export class History {
  constructor(limit = 100) { this.limit = limit; this.clear(); }
  clear() { this.past = []; this.future = []; }
  push(state) {
    this.past.push(state);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current) {
    if (!this.past.length) return null;
    this.future.push(current);
    return this.past.pop();
  }
  redo(current) {
    if (!this.future.length) return null;
    this.past.push(current);
    return this.future.pop();
  }
}

// ---------- Editing. Each returns {ok, message?, voice?, id?}; when ok is false nothing changed. ----------

const fail = message => ({ ok: false, message });
const find = (score, voice, id) => {
  const notes = score.voices[voice];
  const i = notes.findIndex(n => n.id === id);
  return { notes, i, note: notes[i], prev: notes[i - 1], next: notes[i + 1] };
};

/** Clears tie flags that no longer continue the previous note. */
export function cleanTies(score) {
  for (const v of VOICES) {
    let prev = null;
    for (const n of score.voices[v]) {
      if (n.tie && !joins(prev, n)) n.tie = false;
      prev = n;
    }
  }
}

export function shiftPitch(score, voice, id, delta) {
  const { notes, i } = find(score, voice, id);
  let a = i, b = i;
  while (joins(notes[a - 1], notes[a])) a--;
  while (notes[b + 1] && joins(notes[b], notes[b + 1])) b++;
  const midi = notes[i].midi + delta;
  if (midi < 24 || midi > 96) return fail('That is outside the range this app can play.');
  // The spot on the photo moves with the pitch: half a staff space per step.
  const step = m => Math.floor(m / 12) * 7 + ((score.fifths < 0 ? 'CDDEEFGGAABB' : 'CCDDEFFGGAAB')[m % 12].charCodeAt(0) - 60) % 7;
  const drop = (step(midi) - step(notes[i].midi)) * (score.unit || 0) / 2;
  for (let k = a; k <= b; k++) {
    notes[k].midi = midi;
    if (notes[k].y != null) notes[k].y -= drop;
  }
  cleanTies(score);
  return { ok: true, message: b > a ? 'Tied notes moved together.' : '' };
}

export function setDuration(score, voice, id, dur) {
  const { note, next } = find(score, voice, id);
  const room = (next ? next.start : scoreEnd(score)) - note.start;
  const d = round(Math.min(dur, room));
  if (d <= 0 || Math.abs(d - note.dur) < 1e-6)
    return fail(dur > note.dur ? 'No room: the next note starts right after. Move or shorten that one first.' : 'Length did not change.');
  note.dur = d;
  cleanTies(score);
  return { ok: true, message: d < dur - 1e-6 ? 'Made as long as fits before the next note.' : '' };
}

export function moveStart(score, voice, id, delta) {
  const { note, prev, next } = find(score, voice, id);
  const start = round(note.start + delta);
  if (start < 0 || (prev && start < noteEnd(prev) - EPS)) return fail('No room: the note before is in the way.');
  if (start + note.dur > (next ? next.start : scoreEnd(score)) + EPS) return fail('No room: the note after is in the way.');
  note.start = start;
  cleanTies(score);
  return { ok: true };
}

export function removeNote(score, voice, id) {
  const { notes, i } = find(score, voice, id);
  notes.splice(i, 1);
  cleanTies(score);
  return { ok: true, voice, id: null };
}

export function assignVoice(score, voice, id, target) {
  const { notes, i, note } = find(score, voice, id);
  const other = score.voices[target];
  const hits = other.filter(n => n.start < noteEnd(note) - EPS && noteEnd(n) > note.start + EPS);
  let message = `Moved to ${VOICE_NAMES[target]}.`;
  if (hits.length) {
    const h = hits[0];
    if (hits.length > 1 || Math.abs(h.start - note.start) > EPS || Math.abs(h.dur - note.dur) > EPS)
      return fail(`${VOICE_NAMES[target]} already has a different rhythm here. Clear that space first.`);
    other.splice(other.indexOf(h), 1);
    notes.push(h);
    message = `Swapped with the ${VOICE_NAMES[target]} note.`;
  }
  notes.splice(i, 1);
  other.push(note);
  notes.sort((a, b) => a.start - b.start);
  other.sort((a, b) => a.start - b.start);
  cleanTies(score);
  return { ok: true, message, voice: target, id };
}

let serial = 0;
export function addNote(score, voice, from) {
  const notes = score.voices[voice];
  const end = scoreEnd(score);
  const measure = score.measures[measureAt(score, from)];
  let at = from;
  for (const n of notes) {
    if (noteEnd(n) <= at + EPS) continue;
    if (n.start - at >= 0.25 - EPS) break;
    at = noteEnd(n);
  }
  const next = notes.find(n => n.start >= at - EPS);
  const room = (next ? next.start : end) - at;
  if (room < 0.25 - EPS || at > from + (measure ? measure.length : 4))
    return fail(`No empty space for ${VOICE_NAMES[voice]} here. Shorten or delete a note first.`);
  const near = [...notes].sort((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at))[0];
  const note = {
    id: `new-${Date.now().toString(36)}-${serial++}`, start: round(at), dur: round(Math.min(1, room)),
    midi: near ? near.midi : { S: 69, A: 64, T: 57, B: 48 }[voice], x: null, y: null, tie: false,
  };
  notes.push(note);
  notes.sort((a, b) => a.start - b.start);
  cleanTies(score);
  return { ok: true, message: `Added in measure ${measureAt(score, at) + 1}.`, voice, id: note.id };
}

export function toggleTie(score, voice, id) {
  const { note, prev } = find(score, voice, id);
  if (!note.tie && !joins(prev, { ...note, tie: true }))
    return fail('A tie needs the same pitch right before this note.');
  note.tie = !note.tie;
  return { ok: true };
}

/** 16-bit mono WAV from Float32 samples, raised or lowered to a safe peak. */
export function encodeWav(samples, rate) {
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const k = peak > 0 ? 0.89 / peak : 1;
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.round(samples[i] * k * 32767), true);
  return view.buffer;
}
