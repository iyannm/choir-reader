// The singer's view: follow your own line on the page, with help for reading and blending.
import { VOICES, VOICE_NAMES, LINES, noteEnd, clamp, entryBeat, partLine, splits, sungNotes, measureAt } from './logic.js';
import { SOUNDS } from './sound.js';
import * as T from './theory.js';

const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
};
const keep = {
  get(k, d) { try { return localStorage.getItem(`choir.${k}`) || d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`choir.${k}`, v); } catch { /* private mode */ } },
};
const press = (box, key, value) => { for (const b of $(box).children) b.setAttribute('aria-pressed', b.dataset[key] === value); };

const WAYS = { unison: 'Unison', women: 'Women, one voice', men: 'Men, one voice', SA: 'S and A only', TB: 'T and B only', ST: 'S and T only', SAT: 'S, A and T only' };

export class Sing {
  constructor(player) {
    this.player = player;
    this.voice = keep.get('voice', 'S');
    this.half = Object.fromEntries(VOICES.map(v => [v, +keep.get(`half.${v}`, 1) === 2 ? 2 : 1]));   // soprano 1 or 2, and so on
    this.names = keep.get('names', 'abc');
    this.view = keep.get('view', 'line');
    this.hear = 'me';
    this.speed = 1;
    this.organ = clamp(+keep.get('organ', .4), 0, 1);
    player.sound = keep.get('sound', 'organ');
    if (!SOUNDS[player.sound]) player.sound = player.sound === 'choir' ? 'aah' : 'organ';   // 'choir' is the old name
    player.skipIntro = keep.get('intro', 'play') === 'skip';
    $('sound').append(...Object.entries(SOUNDS).map(([k, name]) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: name });
      b.dataset.sound = k;
      return b;
    }));
    this.quiz = null;
    $('iSing').append(...VOICES.map(v => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `v${v}`;
      b.dataset.voice = v;
      b.append(Object.assign(document.createElement('b'), { textContent: v }), Object.assign(document.createElement('span'), { textContent: VOICE_NAMES[v] }));
      b.onclick = () => this.setVoice(v);
      return b;
    }));
    const pick = (box, key, act) => { $(box).onclick = e => { const b = e.target.closest('button'); if (b) act(b.dataset[key]); }; };
    pick('half', 'half', h => { this.half[this.voice] = +h; keep.set(`half.${this.voice}`, h); this.setVoice(this.voice); });
    pick('names', 'names', v => { this.names = v; keep.set('names', v); this.paint(); });
    pick('lineView', 'view', v => { this.view = v; keep.set('view', v); this.fit(); this.follow(true); });
    pick('hear', 'hear', v => { this.hear = v; this.mix(); });
    pick('sound', 'sound', v => {
      keep.set('sound', v);
      player.setSound(v);
      press('sound', 'sound', v);
      const n = this.current();
      if (n && !player.playing) player.audition(n.midi, 1.2);
    });
    pick('intro', 'intro', v => {
      keep.set('intro', v);
      player.skipIntro = v === 'skip';
      press('intro', 'intro', v);
      if (!player.playing && player.position() < entryBeat(this.score)) player.stop();
      else if (player.playing && v === 'skip' && player.position() < entryBeat(this.score)) player.seek(entryBeat(this.score));
      this.follow(true);
    });
    pick('verses', 'verses', v => { player.setOnce(v === 'one'); press('verses', 'verses', v); });
    $('organVol').oninput = e => { this.organ = +e.target.value; keep.set('organ', this.organ); this.mix(); };
    pick('speed', 'speed', v => { this.speed = +v; this.pace(); });
    $('myNote').onclick = () => { const n = this.current(); if (n) player.audition(n.midi, 1.8); };
    $('prevNote').onclick = () => this.step(-1);
    $('nextNote').onclick = () => this.step(1);
    $('repeatLine').onclick = () => this.repeat(!player.loop.on);
    $('startQuiz').onclick = () => this.startQuiz();
    $('endQuiz').onclick = () => this.endQuiz();
    $('quizNext').onclick = () => this.ask();
    $('answers').append(...'CDEFGAB'.split('').map(l => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: l, onclick: () => this.answer(l) });
      b.dataset.letter = l;
      return b;
    }));
    $('film').onclick = e => this.tap(e);
    new ResizeObserver(() => { if (this.score) { this.fit(); this.follow(true); } }).observe($('strip'));
  }

  open(score) {
    this.score = score;
    this.endQuiz();
    this.repeatOff();
    this.drawn = null;
    this.systems = score.image && score.systems?.length ? score.systems : null;
    this.size = score.image;
    $('film').querySelector('svg.staff')?.remove();
    $('filmImg').hidden = !score.image;
    if (score.image) $('filmImg').src = score.image.url; else this.engrave();
    this.unit = score.unit && this.systems ? score.unit : this.size.width / 110;
    this.player.setOnce(false);
    $('versesTool').hidden = !(score.verses > 1);
    $('introTool').hidden = entryBeat(score) <= 0;
    $('pageTool').hidden = !this.systems || !score.image;
    $('lyricsNote').hidden = !!score.image;
    this.setVoice(this.voice);
  }
  /** Called when the singer view is shown again, after notes may have been fixed. */
  show() { this.drawn = null; this.showHalves(); if (!this.score.image) this.engrave(); this.paint(); this.fit(); this.mix(); this.pace(); this.follow(true); this.update(); }

  /** A score with no photo gets a simple drawn staff, one long line. */
  engrave() {
    const s = this.score, u = 12, px = 56, end = s.measures.at(-1).start + s.measures.at(-1).length;
    const width = 60 + end * px, tops = { G: 6 * u, F: 18 * u }, clefs = s.clefs || { S: 'G', A: 'G', T: 'F', B: 'F' };
    this.spots = {};
    const g = svg('svg', { class: 'staff', viewBox: `0 0 ${width} ${28 * u}` });
    for (const top of Object.values(tops)) for (let i = 0; i < 5; i++)
      g.append(svg('line', { x1: 0, x2: width, y1: top + i * u, y2: top + i * u }));
    for (const m of s.measures) g.append(svg('line', { x1: 40 + m.start * px, x2: 40 + m.start * px, y1: tops.G, y2: tops.F + 4 * u }));
    for (const v of LINES) for (const n of s.voices[v]) {
      const top = 'SA'.includes(v[0]) ? tops.G : tops.F, { pos } = T.place(n.midi, s.fifths, 'SA'.includes(v[0]) ? 'G' : 'F');
      const x = 60 + n.start * px, y = top + 4 * u - pos * u / 2;
      this.spots[n.id] = { x, y };
      for (let p = -2; p >= pos; p -= 2) g.append(svg('line', { x1: x - u, x2: x + u, y1: top + 4 * u - p * u / 2, y2: top + 4 * u - p * u / 2 }));
      for (let p = 10; p <= pos; p += 2) g.append(svg('line', { x1: x - u, x2: x + u, y1: top + 4 * u - p * u / 2, y2: top + 4 * u - p * u / 2 }));
      g.append(svg('ellipse', { cx: x, cy: y, rx: u * .62, ry: u * .46, class: n.dur >= 2 ? 'hollow' : '' }));
    }
    $('film').querySelector('svg.staff')?.remove();
    $('film').prepend(g);
    this.size = { width, height: 28 * u };
    this.systems = [{ x0: 0, x1: width, y0: 0, y1: 28 * u, start: 0 }];
    this.score.unit ??= u;
    this.unit = u;
  }
  spot(n) { return this.score.image ? (n.x == null ? null : n) : this.spots[n.id.replace(/^.=/, '')]; }
  /** The score as this stanza sings it. */
  get now() { return this.player.sungNow(); }
  get line() { return partLine(this.now, this.voice, this.half[this.voice]); }
  current() {
    const p = this.player.position();
    return this.line.find(n => noteEnd(n) > p + .001) || this.line.at(-1);
  }

  setVoice(v) {
    this.voice = v;
    keep.set('voice', v);
    press('iSing', 'voice', v);
    $('sing').dataset.voice = v;
    if (!this.score) return;
    this.showHalves();
    if (this.quiz) this.startQuiz();
    this.paint();
    this.fit();
    this.mix();
    this.pace();
    this.follow(true);
    this.update();
  }

  /** Asks "1 or 2?" only when this voice splits in this hymn. */
  showHalves() {
    const v = this.voice, s = this.score, on = splits(s, v);
    $('halfTool').hidden = !on;
    if (!on) return;
    for (const b of $('half').children) b.textContent = `${VOICE_NAMES[v]} ${b.dataset.half}, ${b.dataset.half === '1' ? 'higher' : 'lower'}`;
    press('half', 'half', String(this.half[v]));
    const bars = [...new Set(sungNotes(s, `${v}2`).map(n => measureAt(s, n.start) + 1))];
    const list = bars.length > 1 ? `${bars.slice(0, -1).join(', ')} and ${bars.at(-1)}` : bars[0];
    $('halfNote').textContent = `This voice splits in measure${bars.length > 1 ? "s" : ""} ${list}. Everywhere else you all sing the same notes.`;
  }

  mix() {
    press('hear', 'hear', this.hear);
    press('sound', 'sound', this.player.sound);
    press('intro', 'intro', this.player.skipIntro ? 'skip' : 'play');
    press('verses', 'verses', this.player.once ? 'one' : 'all');
    $('organVol').value = this.organ;
    $('organVol').disabled = this.hear === 'only';   // "Just me" means no organ either
    const m = this.player.mix;
    m.practice = null;
    for (const v of VOICES) {
      const mine = v === this.voice;
      m[v].mute = m[v].solo = false;
      m[v].volume = { only: mine ? 1 : 0, me: mine ? 1 : .22, all: .8, without: mine ? 0 : .8 }[this.hear];
    }
    m.other = splits(this.score, this.voice) ? { bus: `${this.voice}${3 - this.half[this.voice]}`, volume: { only: 0, me: .22, all: .8, without: .8 }[this.hear] } : null;
    Object.assign(m.O, { mute: this.hear === 'only', solo: false, volume: this.organ });
    this.player.setMix();
  }
  pace() {
    press('speed', 'speed', String(this.speed));
    this.player.setTempo(this.score.tempo * this.speed);
  }

  // ---------- Page and marks ----------

  paint() {
    press('names', 'names', this.names);
    const over = $('over'), u = this.unit, { fifths } = this.score;
    over.setAttribute('viewBox', `0 0 ${this.size.width} ${this.size.height}`);
    this.dots = {};
    const shown = this.painted = this.now, mine = [], others = [], line = new Set(this.line);
    for (const v of LINES) for (const n of sungNotes(shown, v)) {
      const p = this.spot(n);
      if (!p) continue;
      const own = line.has(n), text = own && this.names !== 'off' && !this.quiz;
      const g = svg('g', { class: `dot ${v[0]}${own ? ' own' : ''}${text ? ' named' : ''}`, transform: `translate(${p.x} ${p.y})` });
      g.append(svg('circle', { r: u * (own ? 1.02 : .8) }));
      if (text) {
        const t = this.names === 'abc' ? T.spell(n.midi, fifths).name : T.solfa(n.midi, fifths);
        g.append(svg('text', { 'font-size': u * (t.length > 2 ? .92 : t.length > 1 ? 1.1 : 1.35), dy: '.35em' }, t));
      }
      this.dots[`${v}${n.id}`] = g;
      (own ? mine : others).push(g);
    }
    over.replaceChildren(...others, ...mine);
    this.lit = [];
    this.drawn = null;
  }

  fit() {
    const box = $('strip'), film = $('film'), w = box.clientWidth;
    if (!w || !this.size) return;
    const line = this.view === 'line' && this.systems;
    press('lineView', 'view', this.view);
    box.dataset.view = line ? 'line' : 'page';
    if (line) {
      const tall = Math.max(...this.systems.map(s => s.y1 - s.y0)), wide = Math.max(...this.systems.map(s => s.x1 - s.x0));
      const room = Math.max(200, innerHeight * (w < 700 ? .36 : .46));
      // Big enough to read; never so tall that the controls fall off the screen.
      this.k = Math.min(Math.max(11 / this.unit, this.score.image ? w / wide : 0), room / tall);
      box.style.height = `${Math.ceil(tall * this.k)}px`;
    } else {
      this.k = Math.min(w, 1000) / this.size.width;
      box.style.height = '';
    }
    film.style.width = `${this.size.width * this.k}px`;
    film.style.height = `${this.size.height * this.k}px`;
    this.sys = null;
  }

  systemAt(beat) {
    let i = 0;
    this.systems.forEach((s, k) => { if (s.start <= beat + .001) i = k; });
    return i;
  }
  systemEnd(i) { return this.systems[i + 1]?.start ?? this.player.total; }

  /** Smooth place on the page between the heads of my line. */
  xAt(beat) {
    const i = this.systemAt(beat), from = this.systems[i].start, to = this.systemEnd(i);
    const line = this.line.filter(n => n.start >= from - .001 && n.start < to - .001 && this.spot(n));
    if (!line.length) {   // the organ is alone, or this voice rests for the whole row
      const { x0, x1 } = this.systems[i];
      return x0 + (x1 - x0) * clamp((beat - from) / Math.max(.01, to - from), 0, 1);
    }
    let a = line[0], b = null;
    for (const n of line) if (n.start <= beat + .001) a = n; else { b = n; break; }
    const x0 = this.spot(a).x, t0 = a.start;
    const x1 = b ? this.spot(b).x : Math.max(x0, this.systems[i].x1 - 2 * this.unit), t1 = b ? b.start : to;
    return x0 + (x1 - x0) * clamp((beat - t0) / Math.max(.01, t1 - t0), 0, 1);
  }

  follow(jump) {
    if (!this.score || !this.k) return;
    const box = $('strip'), pos = this.player.position();
    if (box.dataset.view === 'line') {
      const i = this.systemAt(pos), s = this.systems[i];
      if (i !== this.sys) {
        this.sys = i;
        const tall = box.clientHeight / this.k, spare = (tall - (s.y1 - s.y0)) / 2;
        $('film').style.marginTop = `${-(s.y0 - spare) * this.k}px`;
      }
      if (jump || this.player.playing) box.scrollLeft = this.xAt(pos) * this.k - box.clientWidth * .38;
    } else {
      $('film').style.marginTop = '';
      const n = this.current(), p = n && this.spot(n);
      if (!p) return;
      const y = p.y * this.k;
      if (jump || y < box.scrollTop + 60 || y > box.scrollTop + box.clientHeight - 90)
        box.scrollTo({ top: y - box.clientHeight / 2, behavior: jump ? 'auto' : 'smooth' });
    }
  }

  update() {
    if (!this.score || $('sing').hidden) return;
    if (this.painted !== this.now && !this.quiz) this.paint();   // the next stanza is sung another way
    this.cue();
    const pos = this.player.position(), now = pos < this.score.intro - .001 ? {} : T.soundingAt(this.now, pos);
    const key = LINES.map(v => now[v]?.id).join() + this.voice + this.half[this.voice] + this.names;
    if (key !== this.drawn) {
      this.drawn = key;
      for (const d of this.lit || []) d.classList.remove('now');
      this.lit = LINES.map(v => now[v] && this.dots[`${v}${now[v].id}`]).filter(Boolean);
      for (const d of this.lit) d.classList.add('now');
      this.card();
    }
    if (this.player.playing) this.follow(false);
  }

  /** Who sings here, as the book says it: "Unison", "S and T only"... */
  cue() {
    const { singers, ways } = this.score, verse = this.player.verse, all = !singers?.length;
    let text = '';
    if (!all) {
      const pos = Math.max(this.player.position(), this.score.intro || 0) + .001;
      const way = ways?.find(w => w.verse === verse && pos >= w.a && pos < w.b);
      const who = way ? WAYS[way.who] || way.who : singers.filter(c => c.start <= pos).at(-1)?.who;
      const rests = !this.line.some(n => n.start >= pos - 1 && n.start < pos + 4) && ` Your voice rests here.`;
      if (who && (who !== 'SATB' || singers.length > 1 || ways?.length)) text = `Now: ${who === 'SATB' ? 'all four voices' : who}.${rests || ''}`;
    }
    if (text !== this.said) { this.said = $('cue').textContent = text; }
  }

  tap(e) {
    const r = $('film').getBoundingClientRect();
    const x = (e.clientX - r.left) / this.k, y = (e.clientY - r.top) / this.k;
    let best = null, gap = Infinity;
    for (const n of this.line) {
      const p = this.spot(n);
      if (!p) continue;
      const d = Math.abs(p.x - x) + Math.abs(p.y - y) * .7;
      if (d < gap) { gap = d; best = n; }
    }
    if (!best || this.quiz) return;
    this.player.seek(best.start);
    if (!this.player.playing) this.player.audition(best.midi, .9);
  }

  step(dir) {
    const n = this.current(), i = clamp(this.line.indexOf(n) + dir, 0, this.line.length - 1), to = this.line[i];
    if (!to) return;
    this.player.seek(to.start);
    this.follow(true);
    if (!this.player.playing) this.player.audition(to.midi, .9);
  }

  repeat(on) {
    if (on) {
      const i = this.systems ? this.systemAt(this.player.position()) : 0, a = this.systems?.[i].start ?? 0;
      let b = this.systems ? this.systemEnd(i) : this.player.total;
      if (!this.score.image) b = Math.min(b, a + 12);
      this.player.setLoop(true, a, b);
    } else this.player.setLoop(false, 0, 0);
    $('repeatLine').setAttribute('aria-pressed', on);
  }
  repeatOff() { this.player.setLoop(false, 0, 0); $('repeatLine').setAttribute('aria-pressed', false); }

  // ---------- Note card ----------

  clef(n) { return n?.clef || this.score.clefs?.[this.voice] || ('SA'.includes(this.voice) ? 'G' : 'F'); }

  card() {
    if (this.quiz) return;
    const n = this.current();
    $('card').hidden = !n;
    if (!n) return;
    const { fifths, beatType } = this.score, s = T.spell(n.midi, fifths), at = T.place(n.midi, fifths, this.clef(n)), whole = T.sung(this.line, n);
    $('noteName').textContent = s.name;
    $('noteSolfa').textContent = T.solfa(n.midi, fifths);
    $('notePlace').textContent = at.words;
    $('noteHint').textContent = at.hint;
    $('noteLength').textContent = `${T.lengthWords(whole.dur, beatType)}${whole.dur > n.dur + .01 || n.tie ? ', tied. Hold it, do not sing it again.' : ''}`;
    $('noteMove').textContent = T.move(n, T.nextSung(this.line, n), fifths);
    $('noteBlend').replaceChildren(...T.blend(this.now, n).map(t => Object.assign(document.createElement('li'), { textContent: t })));
    this.ladder($('ladder'), at.pos, true, n);
  }

  /** Five lines with the note on them. With names on, each line and space shows its letter. */
  ladder(box, pos, letters, n) {
    const low = Math.min(-2, pos - 1), high = Math.max(10, pos + 1), h = 9, y = p => (high - p) * h + 8;
    const g = svg('svg', { viewBox: `0 0 150 ${(high - low) * h + 16}`, role: 'img', 'aria-label': 'Where the note sits on the staff' });
    const bottom = { G: 2, G8: 2, F: 4, C: 3 }[this.clef(n)];
    for (let p = 0; p <= 8; p += 2) g.append(svg('line', { x1: 34, x2: 146, y1: y(p), y2: y(p) }));
    for (let p = -2; p >= pos; p -= 2) g.append(svg('line', { x1: 78, x2: 112, y1: y(p), y2: y(p) }));
    for (let p = 10; p <= pos; p += 2) g.append(svg('line', { x1: 78, x2: 112, y1: y(p), y2: y(p) }));
    if (letters) for (let p = Math.min(0, pos); p <= Math.max(8, pos); p++)
      g.append(svg('text', { x: p % 2 ? 22 : 8, y: y(p), dy: '.35em', class: p === pos ? 'here' : '' }, 'CDEFGAB'[(bottom + p + 70) % 7]));
    g.append(svg('ellipse', { cx: 95, cy: y(pos), rx: 11, ry: 8 }));
    box.replaceChildren(g);
  }

  // ---------- Quiz ----------

  startQuiz() {
    this.player.pause();
    this.quiz = { asked: 0, right: 0, last: null, missed: [] };
    $('quiz').hidden = false;
    $('card').hidden = true;
    $('startQuiz').hidden = true;
    this.paint();
    this.ask();
  }
  endQuiz() {
    if (!$('quiz')) return;
    this.quiz = null;
    $('quiz').hidden = true;
    $('card').hidden = false;
    $('startQuiz').hidden = false;
    if (this.score && this.size) { this.paint(); this.update(); }
  }
  ask() {
    const q = this.quiz;
    for (const b of $('answers').children) { b.disabled = false; b.className = ''; }
    $('quizNext').hidden = true;
    if (q.asked === 10) {
      $('quizAsk').textContent = `You got ${q.right} of 10.`;
      $('quizSay').textContent = q.missed.length ? `Look again at: ${[...new Set(q.missed)].join('; ')}.` : 'You read every one. Try another voice.';
      $('quizPic').replaceChildren();
      $('quizNext').textContent = 'Play again';
      $('quizNext').hidden = false;
      $('quizNext').onclick = () => { $('quizNext').onclick = () => this.ask(); $('quizNext').textContent = 'Next note'; this.startQuiz(); };
      for (const b of $('answers').children) b.disabled = true;
      return;
    }
    const { fifths } = this.score, kinds = new Map(this.line.map(n => [n.midi, n]));
    let pool = [...kinds.keys()].filter(m => m !== q.last);
    if (!pool.length) pool = [...kinds.keys()];
    const midi = pool[Math.floor(Math.random() * pool.length)], same = this.line.filter(n => n.midi === midi);
    q.note = same[Math.floor(Math.random() * same.length)];
    q.last = midi;
    q.asked++;
    q.done = false;
    $('quizAsk').textContent = `${q.asked} of 10. What letter is this note?`;
    $('quizSay').textContent = '';
    this.ladder($('quizPic'), T.place(midi, fifths, this.clef(q.note)).pos, false, q.note);
    this.player.seek(q.note.start);
    this.follow(true);
    $('quiz').scrollIntoView({ block: 'nearest' });
  }
  answer(letter) {
    const q = this.quiz;
    if (!q || q.done) return;
    q.done = true;
    const { fifths } = this.score, s = T.spell(q.note.midi, fifths), at = T.place(q.note.midi, fifths, this.clef(q.note)), ok = letter === s.letter;
    if (ok) q.right++; else q.missed.push(`${s.name}, ${at.words.toLowerCase()}`);
    for (const b of $('answers').children) {
      b.disabled = true;
      if (b.dataset.letter === s.letter) b.className = 'right';
      else if (b.dataset.letter === letter) b.className = 'wrong';
    }
    const flat = s.sign ? ` In this song it is sung as ${s.name}.` : '';
    $('quizSay').textContent = `${ok ? 'Yes' : 'Not quite'}, it is ${s.letter}. ${at.words}. ${at.hint ? at.hint + '.' : ''}${flat}`;
    this.ladder($('quizPic'), at.pos, true, q.note);
    this.player.audition(q.note.midi, 1);
    $('quizNext').hidden = false;
    $('quizNext').focus({ preventScroll: true });
    $('quiz').scrollIntoView({ block: 'nearest' });
  }
}
