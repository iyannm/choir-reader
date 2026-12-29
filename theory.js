// Plain-words music theory for singers. Pure functions, no DOM.
import { LINES, noteEnd, partName } from './logic.js';

const LETTERS = 'CDEFGAB';
const FLAT = [[0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0], [4, -1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]];
const SHARP = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]];
const SOLFA_UP = ['do', 'di', 're', 'ri', 'mi', 'fa', 'fi', 'sol', 'si', 'la', 'li', 'ti'];
const SOLFA_DOWN = ['do', 'ra', 're', 'me', 'mi', 'fa', 'fi', 'sol', 'le', 'la', 'te', 'ti'];
const ORDINAL = ['', '1st', '2nd', '3rd', '4th', '5th'];
const BOTTOM = { G: 30, G8: 23, F: 18, C: 24 };  // step of the bottom line: E4, G2, F3. G8 is treble sounding an octave down (men in unison)
const CLEF = { G: 'treble', F: 'bass', C: 'alto' };
export const HINT = {
  G: { line: 'Lines, bottom up: E G B D F', space: 'Spaces, bottom up: F A C E' },
  F: { line: 'Lines, bottom up: G B D F A', space: 'Spaces, bottom up: A C E G' },
  C: { line: 'Lines, bottom up: F A C E G', space: 'Spaces, bottom up: G B D F' },
};
const mod = (a, n) => ((a % n) + n) % n;

export function spell(midi, fifths) {
  const [l, acc] = (fifths < 0 ? FLAT : SHARP)[mod(midi, 12)];
  const sign = acc < 0 ? '♭' : acc > 0 ? '♯' : '';
  return { letter: LETTERS[l], sign, name: LETTERS[l] + sign, step: (Math.floor(midi / 12) - 1) * 7 + l };
}
export const tonic = fifths => mod(fifths * 7, 12);
export const solfa = (midi, fifths) => (fifths < 0 ? SOLFA_DOWN : SOLFA_UP)[mod(midi - tonic(fifths), 12)];

/** Where a note sits: pos 0 is the bottom line, 1 the first space, 8 the top line. */
export function place(midi, fifths, clef) {
  const pos = spell(midi, fifths).step - (BOTTOM[clef] ?? BOTTOM.G), line = mod(pos, 2) === 0;
  const kind = line ? 'line' : 'space', staff = `${CLEF[clef] || 'treble'} clef`;
  let words;
  if (pos >= 0 && pos <= 8) words = `${ORDINAL[Math.floor(pos / 2) + 1]} ${kind}, ${staff}`;
  else if (pos === -1) words = `Just below the staff, ${staff}`;
  else if (pos === 9) words = `Just above the staff, ${staff}`;
  else {
    const n = pos < 0 ? Math.floor(-pos / 2) : Math.floor((pos - 8) / 2);
    const extra = n === 1 ? 'the first extra line' : `extra line ${n}`;
    words = `${line ? 'On' : pos < 0 ? 'Below' : 'Above'} ${extra} ${pos < 0 ? 'under' : 'over'} the staff, ${staff}`;
  }
  return { pos, kind, words, hint: pos >= 0 && pos <= 8 ? (HINT[clef] || HINT.G)[kind] : '' };
}

const JUMPS = ['', 'step', 'skip (a third)', 'jump of a fourth', 'jump of a fifth', 'jump of a sixth', 'jump of a seventh', 'jump of an octave'];
export function move(from, to, fifths) {
  if (!to) return 'This is your last note.';
  const a = spell(from.midi, fifths), b = spell(to.midi, fifths);
  if (from.midi === to.midi) return `Next: stay on ${b.name}`;
  const n = Math.abs(b.step - a.step), way = to.midi > from.midi ? 'up' : 'down';
  if (!n) return `Next: slide ${way} a half step to ${b.name}`;
  return `Next: ${way} a ${JUMPS[n] || 'big jump'} to ${b.name}`;
}

const LENGTHS = [[.25, 'Sixteenth note'], [1 / 3, 'Triplet eighth note'], [2 / 3, 'Triplet quarter note'], [.5, 'Eighth note'], [.75, 'Dotted eighth note'], [1, 'Quarter note'], [1.5, 'Dotted quarter note'],
  [2, 'Half note'], [3, 'Dotted half note'], [4, 'Whole note'], [6, 'Dotted whole note']];
const COUNT = { .25: 'a quarter of a beat', .33: 'a third of a beat', .67: 'two thirds of a beat', .5: 'half a beat', .75: 'three quarters of a beat', 1: '1 beat', 1.5: '1 and a half beats', 2.5: '2 and a half beats' };
export function lengthWords(dur, beatType = 4) {
  const name = LENGTHS.find(([d]) => Math.abs(d - dur) < .01)?.[1], beats = +(dur * beatType / 4).toFixed(2);
  return `${name ? name + ', ' : ''}${COUNT[beats] || `${beats} beats`}`;
}

const CHORDS = [['major', [0, 4, 7]], ['minor', [0, 3, 7]], ['seventh', [0, 4, 7, 10]], ['minor seventh', [0, 3, 7, 10]],
  ['major seventh', [0, 4, 7, 11]], ['diminished', [0, 3, 6]], ['seventh', [0, 4, 10]]];
/** Name the chord, only when every sung note fits it. */
export function chordOf(midis) {
  const pcs = [...new Set(midis.map(m => mod(m, 12)))];
  const bass = mod(Math.min(...midis), 12);
  // Hymns often leave out the fifth. With only two letters, trust the bass to be the root.
  if (pcs.length === 2) {
    const quality = { 4: 'major', 3: 'minor' }[mod(pcs.find(p => p !== bass) - bass, 12)];
    return quality ? { root: bass, quality, set: pcs } : null;
  }
  for (const [quality, shape] of CHORDS) for (const root of [bass, ...pcs]) {
    const set = shape.map(i => (root + i) % 12);
    if (pcs.length === set.length && pcs.every(p => set.includes(p))) return { root, quality, set };
  }
  return null;
}

export const soundingAt = (score, beat) => Object.fromEntries(LINES.map(v =>
  [v, (score.voices[v] || []).find(n => n.start <= beat + .001 && noteEnd(n) > beat + .001)]).filter(([, n]) => n));

export function blend(score, note) {
  const now = soundingAt(score, note.start), others = LINES.filter(v => now[v] && now[v].id !== note.id);
  const name = v => now[`${v}2`] ? `${partName(v)} 1` : partName(v);
  const out = [];
  const same = others.filter(v => now[v].midi === note.midi).map(name);
  const octave = others.filter(v => now[v].midi !== note.midi && mod(now[v].midi - note.midi, 12) === 0).map(name);
  if (same.length) out.push(`Same note as ${same.join(' and ')}. Sound like one voice.`);
  else if (octave.length) out.push(`Same letter as ${octave.join(' and ')}, an octave apart. Match their vowel.`);
  const chord = others.length >= 2 && chordOf([note, ...others.map(v => now[v])].map(n => n.midi));
  if (chord) {
    const part = chord.set.indexOf(mod(note.midi, 12));
    const root = spell(chord.root, score.fifths).name + ({ major: '', minor: ' minor', seventh: '7', diminished: ' diminished' }[chord.quality] ?? ` ${chord.quality}`);
    const gap = part < 0 ? 0 : mod(note.midi - chord.root, 12);
    const role = gap === 0 ? 'the root. Sing it steady, others tune to you.'
      : gap <= 4 ? 'the third. It gives the chord its color, so keep it in tune and not too loud.'
      : gap <= 7 ? 'the fifth. Listen for the root and lock in with it.'
      : 'the seventh. Lean on it gently.';
    out.push(`Chord: ${root}. You have ${role}`);
  }
  if (!out.length) out.push(others.length ? 'Listen for the other voices around you.' : 'You sing alone here.');
  return out;
}

/** The next note in a voice that is really sung again, skipping ties. */
export function nextSung(line, note) {
  let i = line.findIndex(n => n.id === note.id) + 1;
  while (line[i]?.tie) i++;
  return line[i];
}
/** The note as sung: from its first head through all its ties. */
export function sung(line, note) {
  let i = line.findIndex(n => n.id === note.id);
  while (i > 0 && line[i].tie) i--;
  let dur = line[i].dur;
  for (let k = i + 1; line[k]?.tie; k++) dur += line[k].dur;
  return { ...line[i], dur };
}
