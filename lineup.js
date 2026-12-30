// The home page: services by date, every hymn by number, and (on the PC) typing in the month's line-up.
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null && k !== false));
  return e;
};
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = iso => new Date(`${iso}T12:00:00`);
const longDay = iso => day(iso).toLocaleDateString('en', { weekday: 'long', month: 'long', day: 'numeric' });
const monthName = m => day(`${m}-01`).toLocaleDateString('en', { month: 'long', year: 'numeric' });
/** "574 (382)" is new number 574, printed as 382 in the hymnal. */
export const show = h => h.now ? `${h.now} (${h.number})` : `${h.number}`;
export function parse(text) {
  const m = /^\s*(\d{1,3})\s*(?:\(\s*(\d{1,3})\s*\))?\s*$/.exec(text);
  if (!m || !+m[1] || m[2] && !+m[2]) return null;
  return m[2] ? { number: +m[2], now: +m[1] } : { number: +m[1] };
}

/** Every service in order. Each one also borrows from the service before it: two extra hymns and the officers' prayer hymn. */
export function services(lineups) {
  const all = Object.entries(lineups).flatMap(([month, m]) => m.services.map(s => ({ ...s, month }))).sort((a, b) => a.date < b.date ? -1 : 1);
  return all.map((s, i) => {
    const before = all[i - 1], near = before && day(s.date) - day(before.date) < 8 * 864e5 ? before.hymns : null;   // a gap means the line-up between them is missing
    return { ...s, groups: [
      ['Main hymns', s.hymns.slice(0, 4)], ['Prayer hymn', [s.hymns[4]]], ['Before the text', [s.hymns[5]]],
      ['Extra hymns, sung before the service', near ? near.slice(0, 2) : null], ["First officers' prayer hymn", near ? [near[4]] : null],
    ] };
  });
}

export class Home {
  constructor({ phone, getJson, api, members }) {
    Object.assign(this, { phone, getJson, api, members, hymns: [], lineups: {} });
    $('find').oninput = () => this.drawHymns();
    $('month').onchange = () => this.edit($('month').value);
    $('addDay').onclick = () => this.addDay();
  }

  async load() {
    [this.hymns, this.lineups] = await Promise.all([this.getJson('/scores'), this.getJson('/lineups')]);
    this.byNumber = new Map(this.hymns.filter(h => h.number).map(h => [h.number, h]));
    this.now = new Map();
    for (const m of Object.values(this.lineups)) for (const h of [m.offering, m.recessional, ...m.services.flatMap(s => s.hymns)]) if (h?.now) this.now.set(h.number, h.now);
  }

  async show(tab) {
    const tabs = ['services', 'hymns', ...(this.phone ? [] : ['lineup', 'members', 'add'])];
    this.tab = tabs.includes(tab) ? tab : 'services';
    for (const a of $('homeTabs').children) {
      a.hidden = !tabs.includes(a.dataset.tab);
      if (a.dataset.tab === this.tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    for (const t of ['services', 'hymns', 'lineup', 'members', 'add']) $(`tab-${t}`).hidden = t !== this.tab;
    const note = $('homeNote');
    note.hidden = false;
    if (!this.hymns.length) note.textContent = 'Loading…';
    try { await this.load(); } catch (e) { note.textContent = `Could not load the hymns. ${e.message}`; return; }
    note.hidden = true;
    if (this.tab === 'services') this.drawServices();
    if (this.tab === 'hymns') this.drawHymns();
    if (this.tab === 'members') this.members.show();
    if (this.tab === 'lineup') this.edit($('month').value || Object.keys(this.lineups).filter(m => m >= today().slice(0, 7))[0] || today().slice(0, 7));
  }

  row(h, label) {
    const hymn = this.byNumber.get(h.number), ready = hymn && (hymn.checked || !this.phone);
    const text = el('span', { className: 'what' }, el('span', { className: 'name', textContent: hymn?.title || `Hymn ${show(h)}` }),
      label && el('small', { textContent: label }),
      h.now && el('small', { textContent: `New number ${h.now}. The paper says ${h.number}.` }),
      !ready ? el('small', { textContent: 'Not ready yet' }) : !hymn.checked && el('small', { className: 'warn', textContent: 'Not checked yet, so the choir does not see it' }));
    const kids = [el('span', { className: 'no num', textContent: h.now || h.number }), text];
    return el('li', {}, ready ? el('a', { href: `#/score/${hymn.id}` }, ...kids) : el('div', { className: 'off' }, ...kids));
  }

  drawServices() {
    const every = services(this.lineups).filter(s => s.hymns.some(Boolean)), next = every.filter(s => s.date >= today()), past = every.filter(s => s.date < today()).reverse();
    const box = $('services');
    box.replaceChildren();
    if (!next.length) box.append(el('p', { textContent: this.phone ? 'No line-up yet. Look in All hymns to practise.' : 'No services coming up. Type the month in under Line-up.' }));
    let month = '';
    const card = (s, first) => el('section', { className: 'service' },
      el('h2', {}, longDay(s.date), first && el('span', { className: 'tag', textContent: s.date === today() ? 'Today' : 'Next service' })),
      ...s.groups.map(([name, hymns]) => hymns?.some(Boolean) && el('div', { className: 'group' }, el('h3', { textContent: name }), el('ul', { className: 'hymns' }, ...hymns.filter(Boolean).map(h => this.row(h))))),
      !s.groups[3][1] && !this.phone && el('p', { className: 'quiet', textContent: 'The service before this one is not typed in, so its extra hymns and officers\' prayer hymn are not known.' }));
    next.forEach((s, i) => {
      if (s.month !== month) {
        month = s.month;
        const m = this.lineups[month], monthly = [[m.offering, 'Hymn for offering'], [m.recessional, 'Recessional hymn']].filter(([h]) => h);
        if (monthly.length) box.append(el('section', { className: 'service monthly' }, el('h2', { textContent: `Every service in ${monthName(month)}` }),
          el('ul', { className: 'hymns' }, ...monthly.map(([h, label]) => this.row(h, label)))));
      }
      box.append(card(s, !i));
    });
    if (past.length && !this.phone) box.append(el('details', { className: 'past' }, el('summary', { textContent: `Finished services (${past.length}). The choir does not see these.` }), ...past.map(s => card(s))));
  }

  drawHymns() {
    const words = $('find').value.toLowerCase().split(/\s+/).filter(Boolean);
    const list = this.hymns.filter(h => words.every(w => /^\d+$/.test(w) ? String(h.number || '').startsWith(w) || String(this.now.get(h.number) || '').startsWith(w) : h.title.toLowerCase().includes(w)));
    const line = h => {
      const now = this.now.get(h.number);
      return el('li', {}, el('a', { href: `#/score/${h.id}` }, el('span', { className: 'no num', textContent: h.number || '–' }),
        el('span', { className: 'what' }, el('span', { className: 'name', textContent: h.title || 'Untitled' }), now && el('small', { textContent: `New number ${now}` }),
          !this.phone && !h.checked && el('small', { className: 'warn', textContent: h.warnings ? `Not checked yet. ${h.warnings} place${h.warnings > 1 ? 's' : ''} to look at.` : 'Not checked yet' }))));
    };
    $('hymns').replaceChildren(...list.map(line));
    const checked = this.hymns.filter(h => h.checked).length;
    $('hymnCount').textContent = words.length ? `${list.length} found` : this.phone ? `${list.length} hymns` : `${this.hymns.length} hymns. The choir sees the ${checked} checked ones.`;
  }

  // ---------- Typing in a month ----------

  edit(month) {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    $('month').value = month;
    this.month = month;
    const saved = this.lineups[month] || { services: [] }, [y, m] = month.split('-').map(Number), dates = new Set(saved.services.map(s => s.date));
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) if ([0, 4].includes(new Date(y, m - 1, d).getDay())) dates.add(`${month}-${String(d).padStart(2, '0')}`);
    this.boxes = [];
    const box = (h, name, at) => {
      const input = el('input', { type: 'text', inputMode: 'text', value: h ? show(h) : '', autocomplete: 'off' }), said = el('small');
      input.setAttribute('aria-label', name);
      const b = { ...at, input, said };
      input.oninput = () => { this.judge(b); this.saveSoon(); };
      this.boxes.push(b);
      this.judge(b);
      return el('div', { className: 'cell' }, input, said);
    };
    const roles = ['1st', '2nd', '3rd', '4th', 'Prayer', 'Before the text'];
    $('monthly').replaceChildren(...[['offering', 'Hymn for offering'], ['recessional', 'Recessional hymn']].map(([key, name]) => el('label', {}, el('span', { textContent: name }), box(saved[key], name, { key }))));
    $('grid').replaceChildren(el('div', { className: 'line head' }, el('span'), ...roles.map(r => el('span', { textContent: r }))),
      ...[...dates].sort().map(date => el('div', { className: 'line' }, el('strong', { textContent: day(date).toLocaleDateString('en', { weekday: 'short', day: 'numeric' }) }),
        ...roles.map((r, i) => box(saved.services.find(s => s.date === date)?.hymns[i], `${longDay(date)}, ${r}`, { date, i })))));
    $('lineupState').textContent = '';
  }

  judge(b) {
    const text = b.input.value.trim(), h = parse(text), hymn = h && this.byNumber.get(h.number);
    const renamed = h && !h.now && [...this.now].find(([, now]) => now === h.number);
    b.hymn = h;
    b.bad = !!text && !h;
    b.said.textContent = !text ? '' : !h ? 'Type a number, like 47 or 574 (382)' : renamed ? `${hymn?.title || ''} New number of ${renamed[0]}? Then type ${h.number} (${renamed[0]})` : hymn ? hymn.title : `Hymn ${h.number} is not in the library yet`;
    b.said.className = b.bad || h && !hymn || renamed ? 'warn' : '';
    b.input.setAttribute('aria-invalid', b.bad);
  }

  addDay() {
    const date = prompt('Which day of the month?', '');
    const d = Math.round(+date), iso = `${this.month}-${String(d).padStart(2, '0')}`;
    if (!date || !(d >= 1 && d <= new Date(...this.month.split('-').map(Number), 0).getDate())) return;
    this.collect();
    if (!this.lineups[this.month].services.some(s => s.date === iso)) this.lineups[this.month].services.push({ date: iso, hymns: Array(6).fill(null) });
    this.edit(this.month);
  }

  collect() {
    const month = { offering: null, recessional: null, services: [] }, days = new Map();
    for (const b of this.boxes) {
      if (b.key) month[b.key] = b.hymn || null;
      else { if (!days.has(b.date)) days.set(b.date, Array(6).fill(null)); days.get(b.date)[b.i] = b.hymn || null; }
    }
    for (const [date, hymns] of days) if (hymns.some(Boolean)) month.services.push({ date, hymns });
    this.lineups[this.month] = month;
    return month;
  }

  saveSoon() {
    clearTimeout(this.timer);
    $('lineupState').textContent = 'Saving soon…';
    this.timer = setTimeout(() => this.save(), 700);
  }
  async save() {
    clearTimeout(this.timer);
    this.timer = 0;
    const month = this.month, bad = this.boxes.filter(b => b.bad).length;
    try {
      await this.api(`/lineups/${month}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.collect()) });
      $('lineupState').textContent = bad ? `Saved, but ${bad} box${bad > 1 ? 'es' : ''} I could not read.` : 'Saved on this PC. Open send-to-choir.bat to send it to the phones.';
    } catch (e) { $('lineupState').textContent = `Not saved. ${e.message}`; }
  }
  /** Leaving the page: nothing typed may be lost. */
  async leave() { if (this.timer) await this.save(); }
}
