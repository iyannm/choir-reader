import * as L from './logic.js';
import { LINES, PARTS, VOICES, VOICE_NAMES, partName, noteEnd, noteName, clamp } from './logic.js';
import { Player } from './player.js';
import * as playing from './player.js';
import * as sounds from './sound.js';
import { Roll } from './roll.js';
import { Sing } from './sing.js';
import { Shelf } from './shelf.js';
import { Members } from './members.js';
import { Home, show as numberOf } from './lineup.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const demo = new URLSearchParams(location.search).get('demo') === '1';
const phone = document.documentElement.dataset.site === 'phone'; // published copy: read only, no server
const readOnly = demo || phone;
const shelf = phone ? new Shelf() : null;
let mode = 'sing';

let score = null, sel = null, voice = 'S', route = 0;
const history = new L.History();
const player = new Player(() => { syncTransport(); wake(); });
const sing = new Sing(player);

// ---------- Server ----------

async function api(path, options) {
  let res;
  try { res = await fetch('/api' + path, options); }
  catch { throw new Error('No answer from the Choir Reader server. Is it running?'); }
  if (!res.ok) {
    let text = '';
    try { const d = (await res.json()).detail; text = typeof d === 'string' ? d : d?.[0]?.msg || ''; } catch { /* not JSON */ }
    throw Object.assign(new Error(text || `The server said no (${res.status}).`), { status: res.status });
  }
  return res;
}
let homeHash = '#/services';   // where "Back" goes
const getJson = async path => shelf ? shelf.get(path) : (await api(path)).json();

const home = new Home({ phone, getJson, api, members: phone ? null : new Members(api) });

// ---------- Saving ----------

const saver = {
  version: 0, saved: 0, timer: 0, running: null, error: '',
  get dirty() { return this.version !== this.saved; },
  reset() { clearTimeout(this.timer); this.version = this.saved = 0; this.error = ''; this.show(); },
  touch() {
    if (readOnly) return;
    this.version++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 800);
    this.show();
  },
  async flush() {
    clearTimeout(this.timer);
    if (readOnly) return true;
    while (this.running) await this.running;
    if (!this.dirty) return true;
    this.running = this.put();
    const ok = await this.running;
    this.running = null;
    return ok && this.dirty ? this.flush() : ok;
  },
  async put() {
    const version = this.version, target = score;
    this.error = '';
    this.show(true);
    try {
      const res = await api(`/scores/${encodeURIComponent(target.id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target),
      });
      const back = await res.json().catch(() => null);
      this.saved = version;
      if (score === target && !this.dirty && Array.isArray(back?.warnings)) { score.warnings = back.warnings; showWarnings(); draw(); }
      return true;
    } catch (e) {
      this.error = e.message;
      return false;
    } finally { this.show(); }
  },
  show(busy) {
    const s = $('saveState');
    s.textContent = phone ? '' : demo ? 'Demo: changes are not saved' : busy ? 'Saving…' : this.error ? `Not saved. ${this.error}` : this.dirty ? 'Saving soon…' : 'Saved';
    s.classList.toggle('failed', !!this.error && !busy);
    $('retry').hidden = !this.error || !!busy;
  },
};
$('retry').onclick = () => saver.flush();
addEventListener('beforeunload', e => { if (saver.dirty) e.preventDefault(); });

// ---------- Pages ----------

function showPage(id) {
  for (const p of ['lock', 'home', 'reading', 'score']) $(p).hidden = p !== id;
  scrollTo(0, 0);
}
function showError(box, message) { box.textContent = message; box.hidden = !message; }

/** The singer's name, faint, over the sheet: a picture that gets out shows whose it was. */
function mark(name) {
  const safe = name.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), wide = Math.max(200, name.length * 11 + 70);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${wide}" height="130"><text x="${wide / 2}" y="70" text-anchor="middle" transform="rotate(-18 ${wide / 2} 65)" font-family="sans-serif" font-size="17" fill="#26211a" fill-opacity=".17">${safe}</text></svg>`;
  $('mark').style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

async function go() {
  const mine = ++route;
  await home.leave();
  if (score) {
    player.stop();
    if (!await saver.flush() && !confirm('The last changes are not saved. Leave anyway?')) {
      window.history.replaceState(null, '', `#/score/${encodeURIComponent(score.id)}`);
      return;
    }
    if (mine !== route) return;
    score = null;
    saver.reset();
  }
  document.title = 'Choir Reader';
  if (shelf) {
    if (!await shelf.ready()) return showPage('lock');
    $('openExport').hidden = !shelf.director;
    $('who').hidden = false;
    $('whoName').textContent = `Signed in as ${shelf.name}.`;
    mark(shelf.name);
  }
  if (demo) return openScore(await (await fetch('demo-score.json')).json());
  const [, kind, raw] = location.hash.split('/');
  const id = raw && decodeURIComponent(raw);
  if (kind === 'job' && id) return watchJob(id, mine);
  if (kind === 'score' && id) {
    try {
      // Opened by its link: the new hymn numbers are not here yet. The hymn opens without them too.
      const [s] = await Promise.all([getJson(`/scores/${encodeURIComponent(id)}`), home.now || home.load().catch(() => {})]);
      if (mine === route) openScore(s);
    } catch (e) {
      if (mine !== route) return;
      if (shelf && !shelf.list) { showPage('lock'); return showError($('lockError'), e.message); }
      showHome('hymns');
      showError($('homeError'), `Could not open that score. ${e.message}`);
    }
    return;
  }
  showHome(kind);
}

function showHome(tab) {
  showPage('home');
  showError($('homeError'), '');
  homeHash = `#/${tab || 'services'}`;
  return home.show(tab);
}

async function upload(list) {
  // Page order comes from the file names, so "page 2" lands before "page 10".
  const files = [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!files.length) return;
  if (files.some(f => !/\.(jpe?g|png|pdf|musicxml|xml)$/i.test(f.name)))
    return showError($('homeError'), 'That file type will not work. Use a JPG, PNG, PDF or MusicXML file.');
  showError($('homeError'), '');
  showError($('readError'), '');
  $('stage').textContent = files.length > 1 ? `Sending ${files.length} pages` : 'Sending the file';
  $('elapsed').textContent = '0:00';
  showPage('reading');
  const mine = route;
  const body = new FormData();
  for (const f of files) body.append('file', f);
  try {
    const { jobId } = await (await api('/read', { method: 'POST', body })).json();
    sessionStorage.setItem(`job-${jobId}`, Date.now());
    if (mine === route) location.hash = `#/job/${encodeURIComponent(jobId)}`;
  } catch (e) {
    if (mine !== route) return;
    showHome('add');
    showError($('homeError'), `The file was not sent. ${e.message}`);
  }
}

async function watchJob(id, mine) {
  showPage('reading');
  showError($('readError'), '');
  const began = Number(sessionStorage.getItem(`job-${id}`)) || Date.now();
  const clock = setInterval(() => {
    const s = Math.floor((Date.now() - began) / 1000);
    $('elapsed').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 500);
  const failed = message => { $('stage').textContent = 'Stopped'; showError($('readError'), message); };
  while (mine === route) {
    try {
      const job = await getJson(`/jobs/${encodeURIComponent(id)}`);
      if (mine !== route) break;
      showError($('readError'), '');
      if (job.status === 'done') { location.replace(`#/score/${encodeURIComponent(job.scoreId)}`); break; }
      if (job.status === 'error') { failed(`The page could not be read. ${job.error || ''} Try a flatter, sharper photo.`); break; }
      $('stage').textContent = job.stage || 'Working';
    } catch (e) {
      if (mine !== route) break;
      if (e.status === 404) { failed('This reading job is gone. The server may have restarted. Add the page again.'); break; }
      showError($('readError'), `${e.message} Still trying.`);
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  clearInterval(clock);
}

$('file').onchange = e => { upload(e.target.files); e.target.value = ''; };
$('readBack').onclick = () => { if (location.hash !== homeHash) location.hash = homeHash; else go(); };
$('back').onclick = () => { if (demo) location.href = location.pathname; else location.hash = homeHash; };
for (const type of ['dragover', 'dragleave', 'drop']) addEventListener(type, e => {
  e.preventDefault();
  $('drop').classList.toggle('over', type === 'dragover');
  if (type === 'drop' && !$('home').hidden) upload(e.dataTransfer.files);
});
addEventListener('hashchange', go);

// ---------- Score page ----------

const roll = new Roll({
  scroller: $('roll'), spacer: $('spacer'), canvas: $('canvas'),
  onPick: (v, id) => { select(v, id); listen(); },
  onSeek: beat => { select(voice, null); player.seek(beat); },
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { roll.readColors(); draw(); });
$('zoomIn').onclick = () => roll.zoom(1.25);
$('zoomOut').onclick = () => roll.zoom(0.8);

function openScore(s) {
  score = L.normalizeScore(s);
  history.clear();
  sel = null;
  voice = 'S';
  saver.reset();
  $('title').value = score.title || '';
  $('hymnNo').textContent = hymnNumber();
  $('checkBox').hidden = !score.fromBook || readOnly;
  $('checked').checked = !!score.checked;
  document.title = `${score.title || 'Untitled'} - Choir Reader`;
  player.loop.on = $('loopOn').checked = false;
  player.setScore(score);
  const count = score.measures.length;
  $('loopA').max = $('loopB').max = count;
  $('loopA').value = 1;
  $('loopB').value = Math.min(4, count);
  setTempo(score.tempo, false);
  resetMix();
  showPage('score');
  const img = $('img');
  img.removeAttribute('src');
  if (score.image) img.src = score.image.url;
  $('viewTabs').hidden = !score.image;
  setView(score.image ? 'photo' : 'roll');
  sing.open(score);
  setMode('sing');
  showForm();
  player.stop();
  roll.setScore(score);
  $('roll').scrollLeft = 0;
  $('editMsg').textContent = '';
  showSelection();
  showWarnings();
  syncTransport();
  draw();
}

function setMode(next) {
  mode = next;
  $('sing').hidden = mode !== 'sing';
  $('fix').hidden = mode !== 'fix';
  $('controls').hidden = $('more').hidden = mode !== 'fix';
  $('title').readOnly = mode !== 'fix';
  for (const b of $('modeTabs').children) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  if (mode === 'sing') sing.show();
  else {
    sing.endQuiz();
    sing.repeatOff();
    $('loopOn').checked = false;
    player.setTempo(score.tempo);
    resetMix();
    roll.layout();
    roll.reveal(player.position());
    lastMark = '';
  }
  draw();
}
$('modeTabs').hidden = phone;
$('modeTabs').onclick = e => { if (e.target.dataset.mode) setMode(e.target.dataset.mode); };

function setView(view) {
  document.querySelector('.views').dataset.view = view;
  for (const b of $('viewTabs').children) b.setAttribute('aria-pressed', b.dataset.view === view);
  if (score) { roll.layout(); roll.reveal(player.position()); lastMark = ''; draw(); }
}
$('viewTabs').onclick = e => { const v = e.target.dataset.view; if (v) setView(v); };
matchMedia('(max-width: 1000px)').addEventListener('change', e => {
  if (e.matches && document.querySelector('.views').dataset.view === 'both') setView('photo');
});

// ---------- Drawing ----------

let frame = 0;
function wake() { if (!frame) frame = requestAnimationFrame(tick); }
function tick() {
  frame = 0;
  if (!score) return;
  if (player.playing) roll.reveal(player.position());
  draw();
  if (player.playing) wake();
}

const marks = Object.fromEntries(LINES.map(v => [v, el('div', { className: `mark ${v[0]}`, textContent: v, hidden: true })]));
$('marks').append(...Object.values(marks));
let lastMark = '';

function draw() {
  if (!score) return;
  const pos = player.position(), gains = L.effectiveGains(player.mix);
  const { on, a, b } = player.loop;
  roll.state = { pos, sel, gains, loop: on ? { a, b } : null };
  roll.draw();
  $('seek').value = pos;
  if (mode === 'sing') sing.update();
  const m = L.measureAt(score, pos), unit = 4 / (score.beatType || 4);
  const part = [player.verses > 1 && pos >= score.intro - 0.001 && `Stanza ${player.verse} of ${player.verses}`,
    pos < L.entryBeat(score) - 0.001 ? 'Introduction' : score.form?.length ? (p => p !== 'Stanza' && p)(L.partAt(score, pos, player.verse)) : score.refrain != null && pos >= score.refrain - 0.001 && 'Refrain'].filter(Boolean).join(', ');
  $('where').textContent = player.countingIn ? 'Count-in' :
    `${part ? `${part}. ` : ''}Measure ${m + 1} of ${score.measures.length}, beat ${Math.floor((pos - score.measures[m].start) / unit + 0.001) + 1}`;
  if (score.image && mode === 'fix') drawMarks(pos, gains);
}

function drawMarks(pos, gains) {
  const now = {};
  for (const v of LINES) if (gains[v] > 0)
    now[v] = score.voices[v].find(n => pos >= n.start - 0.001 && pos < noteEnd(n) - 0.001 && n.x != null && n.y != null);
  const key = LINES.map(v => now[v] ? `${now[v].id}@${now[v].midi}` : '-').join();
  if (key === lastMark) return;
  lastMark = key;
  const { width, height } = score.image, placed = [];
  let top = Infinity, bottom = -Infinity;
  for (const v of LINES) {
    const n = now[v];
    marks[v].hidden = !n;
    if (!n) continue;
    // Unison notes share one spot: put their markers side by side.
    const near = placed.filter(p => Math.hypot(p.x - n.x, p.y - n.y) < width * 0.008).length;
    placed.push(n);
    marks[v].style.left = `calc(${n.x / width * 100}% + ${near * 22}px)`;
    marks[v].style.top = `${n.y / height * 100}%`;
    top = Math.min(top, n.y);
    bottom = Math.max(bottom, n.y);
  }
  const box = $('photo');
  if (!placed.length || !box.clientHeight) return;
  const k = $('img').clientHeight / height;
  if (top * k < box.scrollTop + 30 || bottom * k > box.scrollTop + box.clientHeight - 30) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: (top + bottom) / 2 * k - box.clientHeight / 2, behavior: calm ? 'auto' : 'smooth' });
  }
}
$('img').onload = () => { lastMark = ''; draw(); showCrop(); };
$('img').onclick = e => {
  const r = e.target.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width * score.image.width, y = (e.clientY - r.top) / r.height * score.image.height;
  let best = null;
  for (const v of LINES) for (const n of score.voices[v]) {
    if (n.x == null || n.y == null) continue;
    const d = Math.hypot(n.x - x, n.y - y);
    if (!best || d < best.d) best = { d, v, n };
  }
  if (!best) return;
  select(best.v, best.n.id);
  player.seek(best.n.start);
};

// ---------- Selection and editing ----------

const selected = () => sel && score.voices[sel.voice].find(n => n.id === sel.id);
const LENGTHS = [[0.25, 'Sixteenth'], [0.5, 'Eighth'], [0.75, 'Dotted eighth'], [1, 'Quarter'], [1.5, 'Dotted quarter'],
  [2, 'Half'], [3, 'Dotted half'], [4, 'Whole'], [6, 'Dotted whole']];

function select(v, id) {
  voice = v;
  sel = id ? { voice: v, id } : null;
  $('editMsg').textContent = '';
  showSelection();
  const n = selected();
  if (n) roll.reveal(n.start, n.midi);
  draw();
}

function showSelection() {
  const n = selected();
  if (!n) sel = null;
  for (const b of $('pickVoice').children) b.setAttribute('aria-pressed', b.dataset.voice === voice[0]);
  for (const b of $('giveVoice').children) b.disabled = !n || b.dataset.voice === voice;
  $('edit').disabled = !n;
  $('split').disabled = !!voice[1];
  $('split').textContent = `Split into ${voice[0]}1 and ${voice[0]}2`;
  $('undo').disabled = !history.past.length;
  $('redo').disabled = !history.future.length;
  $('tie').setAttribute('aria-pressed', !!n?.tie);
  if (n) {
    const m = L.measureAt(score, n.start), beat = (n.start - score.measures[m].start) / (4 / (score.beatType || 4)) + 1;
    $('readout').textContent = `${partName(!voice[1] && score.voices[`${voice}2`].some(o => Math.abs(o.start - n.start) < 0.02) ? `${voice}1` : voice)} ${noteName(n.midi, score.fifths)}, measure ${m + 1}, beat ${+beat.toFixed(2)}`;
    const options = LENGTHS.some(([d]) => Math.abs(d - n.dur) < 0.001) ? LENGTHS : [[n.dur, `${+n.dur.toFixed(2)} beats`], ...LENGTHS];
    $('dur').replaceChildren(...options.map(([d, name]) => el('option', { value: d, textContent: name, selected: Math.abs(d - n.dur) < 0.001 })));
  } else {
    $('readout').textContent = 'Press a note to fix it.';
    $('dur').replaceChildren();
  }
  showCrop();
}

function showCrop() {
  const n = selected(), img = $('img');
  const ok = !!(score?.image && n && n.x != null && n.y != null && img.complete && img.naturalWidth);
  $('crop').hidden = !ok;
  if (!ok) return;
  const c = $('cropCanvas'), g = c.getContext('2d');
  const k = img.naturalWidth / score.image.width, w = img.naturalWidth * 0.2, h = w * c.height / c.width;
  const cx = n.x * k, cy = n.y * k, z = c.width / w;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, (w / 2 - cx) * z, (h / 2 - cy) * z, img.naturalWidth * z, img.naturalHeight * z);
  g.strokeStyle = roll.c[voice[0]];
  g.lineWidth = 5;
  g.beginPath();
  g.arc(c.width / 2, c.height / 2, 42, 0, Math.PI * 2);
  g.stroke();
}

const snapshot = () => JSON.stringify({ title: score.title, voices: score.voices });

function changed() {
  player.setScore(score);
  $('seek').max = player.total;
  roll.setScore(score);
  lastMark = '';
  saver.touch();
  showSelection();
  draw();
}

function listen() {
  const n = selected();
  if (n && !player.playing) player.audition(n.midi);
}

function edit(fn) {
  const before = snapshot();
  const r = fn();
  if (r.ok) {
    history.push(before);
    if ('id' in r) { sel = r.id ? { voice: r.voice, id: r.id } : null; voice = r.voice; }
    changed();
    const n = selected();
    if (n) roll.reveal(n.start, n.midi);
  } else showSelection();
  $('editMsg').textContent = r.message || '';
  return r.ok;
}
const editNote = (fn, ...args) => { if (selected() && edit(() => fn(score, sel.voice, sel.id, ...args)) && fn !== L.removeNote) listen(); };

function travel(which) {
  const state = history[which](snapshot());
  if (!state) return;
  Object.assign(score, JSON.parse(state));
  $('title').value = score.title;
  $('editMsg').textContent = '';
  changed();
}

function step(dir) {
  const notes = score.voices[voice];
  if (!notes.length) return;
  const n = selected(), pos = player.position();
  let i = n ? notes.indexOf(n) + dir : notes.findIndex(x => noteEnd(x) > pos);
  if (i < 0 && !n) i = notes.length - 1;
  select(voice, notes[clamp(i, 0, notes.length - 1)].id);
  if (!player.playing) player.seek(selected().start);
  listen();
}

for (const [box, act] of [
  ['pickVoice', v => {
    const at = selected()?.start ?? null;
    voice = v;
    const n = at == null ? null : [...score.voices[v]].sort((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at))[0];
    select(v, n?.id);
  }],
  ['giveVoice', v => editNote(L.assignVoice, v)],
]) $(box).append(...VOICES.map(v => {
  const b = el('button', { type: 'button', textContent: v, className: `v${v}`, title: VOICE_NAMES[v], onclick: () => act(v) });
  b.dataset.voice = v;
  b.setAttribute('aria-label', VOICE_NAMES[v]);
  return b;
}));
for (const b of document.querySelectorAll('[data-pitch]')) b.onclick = () => editNote(L.shiftPitch, +b.dataset.pitch);
for (const b of document.querySelectorAll('[data-start]')) b.onclick = () => editNote(L.moveStart, +b.dataset.start);
$('dur').onchange = e => editNote(L.setDuration, +e.target.value);
$('tie').onclick = () => editNote(L.toggleTie);
$('split').onclick = () => editNote(L.splitNote);
function removeSelected() {
  const n = selected();
  if (!n) return;
  editNote(L.removeNote);
  // Leave the playhead in the gap, so "Add note" fills it.
  if (!player.playing) player.seek(n.start);
}
$('del').onclick = removeSelected;
$('add').onclick = () => {
  const n = selected();
  if (edit(() => L.addNote(score, voice, n ? noteEnd(n) : Math.floor(player.position() * 2 + 0.001) / 2))) listen();
};
$('undo').onclick = () => travel('undo');
$('redo').onclick = () => travel('redo');
$('title').onchange = e => {
  history.push(snapshot());
  score.title = e.target.value.trim() || 'Untitled';
  e.target.value = score.title;
  document.title = `${score.title} - Choir Reader`;
  saver.touch();
  showSelection();
};

// How the hymn is played: how long the organ is alone, and how many stanzas.
function showForm() {
  const n = score.measures.findIndex(m => m.start >= score.intro - 0.001);
  $('introBars').max = score.measures.length - 1;
  $('introBars').value = Math.max(0, n);
  $('verseCount').value = score.verses;
  const printed = !!score.form?.length;   // hymns from the book carry their own order
  $('introBars').disabled = $('verseCount').disabled = printed;
  $('orderNote').textContent = printed ? `Order from the book: ${score.order}${score.form.some(p => p.part === 'Amen') ? ', then Amen' : ''}. The very last note is held longer.`
    : 'After the introduction it plays stanza and refrain once per stanza. The very last note is held longer.';
}
$('checked').onchange = async e => {
  const target = score, on = e.target.checked;
  try {
    if (!await saver.flush()) throw new Error('Your last changes are not saved yet.');
    await api(`/scores/${target.id}/checked`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checked: on }) });
    target.checked = on;
  } catch (err) { e.target.checked = !on; $('editMsg').textContent = `Not saved. ${err.message}`; }
};
$('introBars').onchange = e => {
  const n = clamp(Math.round(+e.target.value) || 0, 0, score.measures.length - 1);
  score.intro = score.measures[n].start;
  showForm();
  changed();
};
$('verseCount').onchange = e => { score.verses = clamp(Math.round(+e.target.value) || 1, 1, 9); showForm(); changed(); };

function showWarnings() {
  $('warnBox').hidden = !score.warnings.length;
  $('warnings').replaceChildren(...score.warnings.map(w => el('li', {}, el('button', {
    type: 'button', textContent: w.tempo ? w.message : `Measure ${w.measure + 1}: ${w.message}`,
    onclick: () => {
      const m = score.measures[clamp(w.measure, 0, score.measures.length - 1)];
      select(voice, null);
      player.seek(m.start);
      roll.reveal(m.start);
    },
  }))));
}

// ---------- Player controls ----------

function syncTransport() {
  $('play').textContent = player.playing ? 'Pause' : player.starting ? 'Loading' : 'Play';
  $('seek').max = player.total;
  if (score) { if (!player.playing) roll.reveal(player.position()); draw(); }
}
$('play').onclick = () => player.toggle();
$('stop').onclick = () => player.stop();
$('seek').oninput = e => player.seek(+e.target.value);
$('countIn').onchange = e => { player.countIn = e.target.checked; };
$('more').onclick = e => {
  const open = $('controls').classList.toggle('open');
  e.currentTarget.setAttribute('aria-expanded', open);
};

function setTempo(bpm, save = true) {
  const t = clamp(Math.round(bpm) || 90, 40, 160);
  player.setTempo(t);
  $('tempo').value = $('tempoNum').value = t;
  if (save && score.tempo !== t) { score.tempo = t; saver.touch(); }
}
$('tempo').oninput = e => setTempo(+e.target.value);
$('tempoNum').onchange = e => setTempo(+e.target.value);

function setLoop() {
  const max = score.measures.length;
  let a = clamp(Math.round(+$('loopA').value) || 1, 1, max), b = clamp(Math.round(+$('loopB').value) || max, 1, max);
  if (b < a) [a, b] = [b, a];
  $('loopA').value = a;
  $('loopB').value = b;
  const last = score.measures[b - 1];
  player.setLoop($('loopOn').checked, score.measures[a - 1].start, last.start + last.length);
  draw();
}
for (const id of ['loopOn', 'loopA', 'loopB']) $(id).onchange = setLoop;

const strips = {};
for (const v of PARTS) {
  const volume = el('input', { type: 'range', min: 0, max: 1, step: 0.01 });
  volume.setAttribute('aria-label', `${partName(v)} volume`);
  volume.oninput = () => { player.mix[v].volume = +volume.value; syncMix(); };
  const button = (text, act) => el('button', { type: 'button', textContent: text, title: `${text}: ${partName(v)}`, onclick: () => { act(); syncMix(); } });
  const mute = button('Mute', () => { player.mix[v].mute = !player.mix[v].mute; });
  const solo = button('Solo', () => { player.mix[v].solo = !player.mix[v].solo; });
  const practice = button('Practice', () => {
    const on = player.mix.practice !== v;
    player.mix.practice = on ? v : null;
    // A leftover mute or solo would hide the voice being practised.
    if (on) for (const o of PARTS) Object.assign(player.mix[o], { mute: false, solo: false });
  });
  for (const b of [mute, solo, practice]) b.setAttribute('aria-label', `${b.textContent} ${partName(v)}`);
  strips[v] = { volume, mute, solo, practice };
  $('mixer').append(el('div', { className: 'strip' },
    el('span', { className: `badge ${v}`, textContent: v, title: partName(v) }), volume,
    el('div', { className: 'seg' }, mute, solo, ...(v === 'O' ? [] : [practice]))));
}
function syncMix() {
  for (const v of PARTS) {
    const m = player.mix[v], s = strips[v];
    s.volume.value = m.volume;
    s.mute.setAttribute('aria-pressed', m.mute);
    s.solo.setAttribute('aria-pressed', m.solo);
    s.practice.setAttribute('aria-pressed', player.mix.practice === v);
  }
  player.setMix();
  lastMark = '';
  draw();
}
function resetMix() {
  player.mix.practice = player.mix.other = null;
  for (const v of VOICES) Object.assign(player.mix[v], { volume: 0.8, mute: false, solo: false });
  Object.assign(player.mix.O, { volume: sing.organ, mute: false, solo: false });
  syncMix();
}
$('resetMix').onclick = resetMix;

// ---------- Export ----------

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const hymnNumber = () => score.number ? numberOf({ number: score.number, now: home.now?.get(score.number) }) : '';
/** Voice first, then the hymn number: "Soprano 204 alone.mp3". A hymn without a number uses its title. */
const fileName = (part, ext, how = '') => `${[part, hymnNumber() || score.title || 'Hymn', how].filter(Boolean).join(' ').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim()}.${ext}`;

// On a phone only the director's sign-in brings the export code along.
const exporter = async () => {
  const [code, { Mp3Encoder }] = await Promise.all([shelf ? shelf.exportCode() : import('./export.js'), import('./lamejs.js')]);
  return code.default({ logic: L, sound: sounds, player: playing, Mp3Encoder });
};
let exporting = false;
async function runExport(label, work) {
  if (exporting) return;
  exporting = true;
  $('exportMsg').textContent = `Making ${label}…`;
  try { await work(); $('exportMsg').textContent = `${label} is ready in your downloads.`; }
  catch (e) { $('exportMsg').textContent = `${label} failed. ${e.message}`; }
  finally { exporting = false; }
}
const mp3 = (name, how, gains) => runExport(how ? `${name} ${how}` : name, async () =>
  download(await (await exporter())(score, { tempo: player.tempo, gains, countIn: $('mp3Count').checked,
    sound: player.sound, skipIntro: player.skipIntro, verses: player.verses }), fileName(name, 'mp3', how)));
const serverFile = (kind, v, label) => runExport(label, async () => {
  if (!await saver.flush()) throw new Error('Your last changes are not saved yet, so the file would be old.');
  const res = await api(`/scores/${encodeURIComponent(score.id)}/export/${kind}/${v}`);
  download(await res.blob(), fileName(v === 'all' ? 'Full choir' : partName(v), kind === 'midi' ? 'mid' : 'musicxml'));
});

const withOrgan = gains => ({ ...gains, O: $('mp3Organ').checked ? player.mix.O.volume : 0 });
// A voice that splits gets one row for each half.
const exportRow = v => {
  const name = v === 'all' ? 'Full choir' : partName(v), others = quiet => ({
    ...Object.fromEntries(VOICES.map(o => [o, o === v[0] ? 1 : quiet])), ...(v[1] ? { [`${v[0]}${3 - v[1]}`]: quiet } : {}) });
  const button = (text, act, off) => el('button', { type: 'button', textContent: text, onclick: act, disabled: !!off, title: off ? 'Not in the demo' : '' });
  const tracks = v === 'O' ? [button('MP3', () => mp3(name, '', { O: 1 }))] : v === 'all' ? [button('MP3', () => mp3(name, '', withOrgan({ S: 1, A: 1, T: 1, B: 1 })))] : [
    button('MP3 alone', () => mp3(name, 'alone', others(0))),
    button('MP3, others quiet', () => mp3(name, 'loud', withOrgan(others(0.2)))),
  ];
  return el('div', { className: 'exrow' },
    el('span', { className: `badge ${v === 'all' ? v : v[0]}`, textContent: v === 'all' ? '4' : v }), el('span', { textContent: name }),
    el('div', { className: 'row' }, ...tracks,
      ...(phone ? [] : [button('MIDI', () => serverFile('midi', v, `${name} MIDI`), demo), ...(v === 'O' ? [] : [button('MusicXML', () => serverFile('musicxml', v, `${name} MusicXML`), demo)])])));
};
$('openExport').onclick = () => {
  if (shelf && !shelf.director) return;
  const rows = VOICES.flatMap(v => L.splits(score, v) ? [`${v}1`, `${v}2`] : [v]);
  $('exportRows').replaceChildren(...['all', ...rows, 'O'].map(exportRow));
  $('exportTempo').textContent = player.tempo; $('exportMsg').textContent = ''; $('export').showModal(); };
$('closeExport').onclick = () => $('export').close();

// ---------- Keyboard ----------

// Space means play/pause, except when a control was reached with Tab: then it presses that control.
let byKeyboard = false;
addEventListener('pointerdown', () => { byKeyboard = false; }, true);
const isTyping = t => t.matches?.('input:not([type=range]):not([type=checkbox]), textarea, select');
const ownsSpace = t => isTyping(t) || (byKeyboard && t.matches?.('button, a, input[type=checkbox]'));

addEventListener('keydown', e => {
  if (e.key === 'Tab') byKeyboard = true;
  if (!score || $('export').open || e.altKey) return;
  const t = e.target, ctrl = e.ctrlKey || e.metaKey;
  if (e.key === ' ' && !ctrl) {
    if (ownsSpace(t)) return;
    e.preventDefault();
    if (!e.repeat) player.toggle();
    return;
  }
  if (isTyping(t)) return;
  if (ctrl) {
    const k = e.key.toLowerCase();
    if (mode === 'fix' && (k === 'z' || k === 'y')) { e.preventDefault(); travel(k === 'y' || e.shiftKey ? 'redo' : 'undo'); }
    return;
  }
  if (t.matches?.('input[type=range]')) return;
  const act = {
    ...(mode === 'sing' ? { ArrowLeft: () => sing.step(-1), ArrowRight: () => sing.step(1) } : {
    ArrowUp: selected() && (() => editNote(L.shiftPitch, e.shiftKey ? 12 : 1)),
    ArrowDown: selected() && (() => editNote(L.shiftPitch, e.shiftKey ? -12 : -1)),
    ArrowLeft: () => step(-1),
    ArrowRight: () => step(1),
    Delete: selected() && removeSelected,
    Escape: () => select(voice, null) }),
  }[e.key];
  if (act) { e.preventDefault(); act(); }
});
addEventListener('keyup', e => {
  if (e.key === ' ' && score && !$('export').open && !ownsSpace(e.target)) e.preventDefault();
});

if (shelf) {
  $('lockForm').onsubmit = async e => {
    e.preventDefault();
    showError($('lockError'), '');
    const button = e.target.querySelector('button');
    button.disabled = true;
    try { await shelf.unlock($('pass').value, $('code').value); $('pass').value = $('code').value = ''; go(); }
    catch (err) { showError($('lockError'), err.message); }
    finally { button.disabled = false; }
  };
  $('signOut').onclick = () => { shelf.forget(); location.hash = '#/services'; location.reload(); };
  // Saving the sheet picture by a long press is not for the choir.
  for (const kind of ['contextmenu', 'dragstart']) $('sing').addEventListener(kind, e => { if (!shelf.director) e.preventDefault(); });
}
go();
