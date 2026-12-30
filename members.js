// The Members page, on the PC only: the two passwords and everybody's own code.
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const SITE = 'https://iyannm.github.io/choir-reader/';

export class Members {
  constructor(api) {
    this.api = api;
    for (const id of ['choirPass', 'directorPass']) $(id).onchange = () => this.save({ choir: $('choirPass').value, director: $('directorPass').value });
    $('addMembers').onsubmit = e => {
      e.preventDefault();
      const names = $('newNames').value.split('\n').map(n => n.trim()).filter(Boolean);
      if (!names.length) return;
      this.data.members.push(...names.map(name => ({ name, on: true })));
      this.save().then(ok => { if (ok) $('newNames').value = ''; });
    };
  }

  async show() {
    try { this.data = await (await this.api('/access')).json(); this.draw(); }
    catch (e) { $('memberState').textContent = `Could not load the members. ${e.message}`; }
  }

  async save(passwords = {}) {
    const body = { ...this.data, ...passwords };
    try {
      this.data = await (await this.api('/access', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
      this.draw();
      $('memberState').textContent = 'Saved on this PC. Open send-to-choir.bat so it works on the phones.';
      return true;
    } catch (e) {
      this.data = await (await this.api('/access')).json().catch(() => this.data);
      this.draw();
      $('memberState').textContent = `Not saved, so I put the old one back. ${e.message}`;
      return false;
    }
  }

  invite(m) {
    return `Choir Reader: ${SITE}\nPassword: ${m.director ? this.data.director : this.data.choir}\nYour own code: ${m.code}\nThis code is only for ${m.name}. Please do not share it.`;
  }

  draw() {
    $('choirPass').value = this.data.choir;
    $('directorPass').value = this.data.director;
    const button = (text, onclick) => el('button', { type: 'button', textContent: text, onclick });
    const row = m => {
      const name = el('input', { type: 'text', value: m.name, onchange: e => { if (e.target.value.trim()) { m.name = e.target.value; this.save(); } else e.target.value = m.name; } });
      name.setAttribute('aria-label', 'Name');
      const copy = button('Copy invite', async () => {
        try { await navigator.clipboard.writeText(this.invite(m)); copy.textContent = 'Copied'; } catch { copy.textContent = 'Could not copy'; }
        setTimeout(() => { copy.textContent = 'Copy invite'; }, 1500);
      });
      return el('li', { className: m.on ? '' : 'isoff' }, name, el('code', { className: 'code', textContent: m.code }),
        el('span', { className: 'quiet', textContent: `${m.director ? 'Director, can export' : 'Choir'}${m.on ? '' : '. Off'}` }),
        el('div', { className: 'row' }, copy,
          button(m.on ? 'Turn off' : 'Turn on', () => { m.on = !m.on; this.save(); }),
          button('New code', () => { if (confirm(`Give ${m.name} a new code? The old one stops working.`)) { m.newCode = true; this.save(); } }),
          button('Remove', () => { if (confirm(`Remove ${m.name}?`)) { this.data.members = this.data.members.filter(o => o !== m); this.save(); } })));
    };
    $('memberList').replaceChildren(...this.data.members.map(row));
  }
}
