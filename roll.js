import { VOICES, noteEnd, noteName, scoreEnd } from './logic.js';

const GUTTER = 46, HEAD = 28;
const BLACK = new Set([1, 3, 6, 8, 10]);

/** Piano roll. The canvas stays viewport-sized and sticky; a spacer gives the scroll range. */
export class Roll {
  constructor({ scroller, spacer, canvas, onPick, onSeek }) {
    Object.assign(this, { scroller, spacer, canvas, onPick, onSeek });
    this.g = canvas.getContext('2d');
    this.px = 68;
    this.state = { pos: 0, sel: null, gains: { S: 1, A: 1, T: 1, B: 1 }, loop: null };
    scroller.addEventListener('scroll', () => this.draw(), { passive: true });
    canvas.addEventListener('click', e => this.#click(e));
    new ResizeObserver(() => { this.layout(); this.draw(); }).observe(scroller);
    this.readColors();
  }

  readColors() {
    const css = getComputedStyle(document.documentElement);
    const c = n => css.getPropertyValue(n).trim();
    this.c = { S: c('--s'), A: c('--a'), T: c('--t'), B: c('--b'), on: c('--on-voice'), ink: c('--ink'), soft: c('--soft'),
      line: c('--line'), paper: c('--card'), shade: c('--shade'), accent: c('--accent'), loop: c('--loop') };
  }

  setScore(score) {
    this.score = score;
    this.total = scoreEnd(score);
    let lo = 127, hi = 0;
    for (const v of VOICES) for (const n of score.voices[v]) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
    if (lo > hi) { lo = 48; hi = 72; }
    this.lo = lo - 2;
    this.hi = hi + 2;
    this.items = [];
    for (const v of VOICES) for (const n of score.voices[v]) {
      const same = VOICES.filter(o => o === v || score.voices[o].some(m =>
        m.midi === n.midi && m.start < noteEnd(n) - 0.01 && noteEnd(m) > n.start + 0.01));
      this.items.push({ n, v, same });
    }
    this.layout();
  }

  layout() {
    if (!this.score) return;
    const w = this.scroller.clientWidth, h = this.scroller.clientHeight;
    if (!w || !h) return;
    const rows = this.hi - this.lo + 1;
    this.row = Math.min(22, Math.max(14, (h - HEAD) / rows));
    this.spacer.style.width = `${GUTTER + this.total * this.px + 60}px`;
    this.spacer.style.height = `${Math.max(h, HEAD + rows * this.row)}px`;
    const dpr = devicePixelRatio || 1;
    this.w = w; this.h = h;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  zoom(factor) {
    const mid = this.state.pos;
    this.px = Math.min(160, Math.max(24, this.px * factor));
    this.layout();
    this.reveal(mid);
    this.draw();
  }

  #x(beat) { return GUTTER + beat * this.px - this.scroller.scrollLeft; }
  #y(midi) { return HEAD + (this.hi - midi) * this.row - this.scroller.scrollTop; }

  reveal(beat, midi) {
    const x = this.#x(beat);
    if (x < GUTTER + 10 || x > this.w * 0.8) this.scroller.scrollLeft += x - (GUTTER + (this.w - GUTTER) * 0.2);
    if (midi != null) {
      const y = this.#y(midi);
      if (y < HEAD + this.row || y > this.h - 2 * this.row) this.scroller.scrollTop += y - this.h / 2;
    }
  }

  #rect({ n, v, same }) {
    const h = (this.row - 1) / same.length;
    return [this.#x(n.start), this.#y(n.midi) + h * same.indexOf(v), Math.max(5, n.dur * this.px - 2), h];
  }

  #click(e) {
    const box = this.canvas.getBoundingClientRect();
    const px = e.clientX - box.left, py = e.clientY - box.top;
    if (py > HEAD && px > GUTTER) {
      let best = null, bestD = 7;
      for (const it of this.items) {
        const [x, y, w, h] = this.#rect(it);
        const d = Math.hypot(Math.max(x - px, 0, px - x - w), Math.max(y - py, 0, py - y - h));
        if (d < bestD) { bestD = d; best = it; }
      }
      if (best) return this.onPick(best.v, best.n.id);
    }
    if (px > GUTTER) this.onSeek((px - GUTTER + this.scroller.scrollLeft) / this.px);
  }

  draw() {
    if (!this.score || !this.scroller.clientWidth) return;
    if (this.w !== this.scroller.clientWidth || this.h !== this.scroller.clientHeight) this.layout();
    const { g, c, w, h, state, score, row } = this;
    g.fillStyle = c.paper;
    g.fillRect(0, 0, w, h);
    for (let m = this.lo; m <= this.hi; m++) if (BLACK.has(m % 12)) {
      g.fillStyle = c.shade;
      g.fillRect(0, this.#y(m), w, row);
    }
    if (state.loop) {
      g.fillStyle = c.loop;
      g.fillRect(this.#x(state.loop.a), 0, (state.loop.b - state.loop.a) * this.px, h);
    }
    const unit = 4 / (score.beatType || 4);
    for (const m of score.measures) {
      const x = this.#x(m.start);
      if (x > w || x + m.length * this.px < 0) continue;
      g.fillStyle = c.line;
      for (let b = unit; b < m.length - 0.01; b += unit) g.fillRect(this.#x(m.start + b), HEAD, 1, h);
      g.fillStyle = c.soft;
      g.fillRect(x - 1, 0, 2, h);
    }
    g.fillStyle = c.soft;
    g.fillRect(this.#x(this.total) - 1, 0, 3, h);

    g.textBaseline = 'middle';
    const labels = [];
    for (const it of this.items) {
      const [x, y, nw, nh] = this.#rect(it);
      if (x > w || x + nw < GUTTER) continue;
      const lit = state.pos >= it.n.start && state.pos < noteEnd(it.n) && state.gains[it.v] > 0;
      const chosen = state.sel?.id === it.n.id && state.sel.voice === it.v;
      g.globalAlpha = state.gains[it.v] > 0 || chosen ? 1 : 0.25;
      g.fillStyle = c[it.v];
      g.fillRect(x, y, nw, nh);
      if (it.n.tie) { g.fillStyle = c.ink; g.fillRect(x - 5, y + nh / 2 - 1.5, 9, 3); }
      g.globalAlpha = 1;
      if (lit) { g.strokeStyle = c.ink; g.lineWidth = 2; g.strokeRect(x, y, nw, nh); }
      if (chosen) labels.push(() => {
        g.strokeStyle = c.accent; g.lineWidth = 3;
        g.strokeRect(x - 3, y - 3, nw + 6, nh + 6);
      });
      if (it.same[0] === it.v) labels.push(() => {
        const name = noteName(it.n.midi, score.fifths), who = it.same.join('+');
        g.font = '700 11px system-ui, sans-serif';
        const text = [`${who} ${name}`, who].find(t => g.measureText(t).width < nw - 4);
        if (!text) return;
        g.globalAlpha = it.same.some(v => state.gains[v] > 0) ? 1 : 0.5;
        g.fillStyle = c.on;
        g.fillText(text, Math.max(x + 4, GUTTER + 4), this.#y(it.n.midi) + row / 2);
        g.globalAlpha = 1;
      });
    }
    labels.forEach(f => f());

    const p = this.#x(state.pos);
    g.fillStyle = c.accent;
    g.fillRect(p - 1, 0, 3, h);

    g.fillStyle = c.paper;
    g.fillRect(0, 0, GUTTER, h);
    g.fillRect(0, 0, w, HEAD);
    g.fillStyle = c.soft;
    g.fillRect(GUTTER - 1, 0, 1, h);
    g.fillRect(0, HEAD - 1, w, 1);
    g.font = '12px system-ui, sans-serif';
    g.fillStyle = c.ink;
    for (let m = this.lo; m <= this.hi; m++) {
      const y = this.#y(m) + row / 2;
      if (!BLACK.has(m % 12) && y > HEAD + 6) g.fillText(noteName(m, score.fifths), 8, y);
    }
    const warned = new Set(score.warnings.map(x => x.measure));
    g.font = '700 13px system-ui, sans-serif';
    score.measures.forEach((m, i) => {
      const x = this.#x(m.start);
      if (x < GUTTER - 4 || x > w) return;
      g.fillStyle = c.ink;
      g.fillText(`${i + 1}${warned.has(i) ? '  check' : ''}`, x + 5, HEAD / 2);
    });
    if (p >= GUTTER) {
      g.fillStyle = c.accent;
      g.beginPath(); g.moveTo(p - 7, HEAD - 10); g.lineTo(p + 8, HEAD - 10); g.lineTo(p + 0.5, HEAD); g.fill();
    }
  }
}
