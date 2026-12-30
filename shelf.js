// The published phone copy has no server. Scores are locked files, opened with a password and your own code.
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const store = { get() { try { return localStorage.getItem('choir.key'); } catch { return null; } },
  set(v) { try { v ? localStorage.setItem('choir.key', v) : localStorage.removeItem('choir.key'); } catch { /* private mode */ } } };

/** The same as secret() in access.py. */
const secret = (password, code) => `${password.trim().toLowerCase()}\n${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;

export class Shelf {
  constructor() { this.pictures = new Map(); }
  async file(name) {
    let res;
    try { res = await fetch(`scores/${name}`, { cache: 'no-cache' }); } catch { throw new Error('No internet. Try again when you are online.'); }
    if (!res.ok) throw new Error('That score is not here any more.');
    return res;
  }
  async read(name, key) {
    const data = new Uint8Array(await (await this.file(name)).arrayBuffer());
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
  }
  /** The keys change when the members change. A page that was open then still has the old key, so get the new one and try again. */
  async open(name, which = 'key') {
    try { return await this.read(name, this[which]); } catch (e) { if (e.name !== 'OperationError') throw e; }
    await this.renew();
    try { return await this.read(name, this[which]); } catch (e) {
      throw e.name === 'OperationError' ? new Error('The choir site is being updated. Try again in a few minutes.') : e;
    }
  }
  renew() {
    return this.renewing ||= (async () => {
      const saved = store.get() || this.raw;
      let ok;
      try { ok = saved && await this.use(b64(saved), await (await this.file('lock.json')).json()); } catch (e) {
        throw e.name === 'OperationError' ? new Error('The choir site is being updated. Try again in a few minutes.') : e;
      }
      if (ok) return;
      this.forget();
      this.list = this.lineups = this.key = this.exportKey = null;
      throw new Error('Your code or password changed. Sign in again.');
    })().finally(() => { this.renewing = null; });
  }
  async json(name) { return JSON.parse(new TextDecoder().decode(await this.open(name))); }
  /** raw comes from password + code. It opens one slot of lock.json, and the slot holds this person's keys. */
  async use(raw, lock) {
    const mine = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    for (const slot of lock.slots || []) {
      const data = b64(slot);
      let card;
      try { card = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, mine, data.slice(12)))); } catch { continue; }
      const key = k => crypto.subtle.importKey('raw', b64(k), 'AES-GCM', false, ['decrypt']);
      this.key = await key(card.key);
      this.exportKey = card.export ? await key(card.export) : null;
      this.name = card.name;
      this.raw = btoa(String.fromCharCode(...raw));
      this.list = JSON.parse(new TextDecoder().decode(await this.read('index.bin', this.key)));
      this.lineups = null;
      return true;
    }
    return false;
  }
  get director() { return !!this.exportKey; }
  forget() { store.set(null); this.raw = null; }
  async ready() {
    if (this.list) return true;
    const saved = store.get();
    if (!saved) return false;
    try {
      if (await this.use(b64(saved), await (await this.file('lock.json')).json())) return true;
      this.forget();   // turned off, or the password changed
    } catch { /* no internet: try again next time */ }
    return false;
  }
  async unlock(password, code) {
    const lock = await (await this.file('lock.json')).json();
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret(password, code)), 'PBKDF2', false, ['deriveBits']);
    const raw = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64(lock.salt), iterations: lock.rounds }, base, 256));
    if (!await this.use(raw, lock)) throw new Error('That code and password do not open it. Check both.');
    store.set(btoa(String.fromCharCode(...raw)));
  }
  /** The part of the app that makes files. Locked with a key only the director gets. */
  exportCode() {
    return this.code ||= (async () => {
      const url = URL.createObjectURL(new Blob([await this.open('export.bin', 'exportKey')], { type: 'text/javascript' }));
      try { return await import(url); } finally { URL.revokeObjectURL(url); }
    })().catch(e => { this.code = null; throw e; });
  }
  async get(path) {
    if (path === '/scores') return this.list;
    if (path === '/lineups') return this.lineups ||= await this.json('lineups.bin').catch(() => ({}));
    const id = path.split('/').pop();
    if (!/^[0-9a-f]{12}$/.test(id)) throw new Error('That link is not right.');
    const score = await this.json(`${id}.bin`);
    if (score.image) {
      if (!this.pictures.has(id)) this.pictures.set(id, URL.createObjectURL(new Blob([await this.open(`${id}.pic`)], { type: score.image.type || 'image/jpeg' })));
      score.image.url = this.pictures.get(id);
    }
    return score;
  }
}
