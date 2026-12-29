// The published phone copy has no server. Scores are locked files, opened with the choir password.
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const store = { get() { try { return localStorage.getItem('choir.key'); } catch { return null; } },
  set(v) { try { v ? localStorage.setItem('choir.key', v) : localStorage.removeItem('choir.key'); } catch { /* private mode */ } } };

export class Shelf {
  constructor() { this.pictures = new Map(); }
  async file(name) {
    let res;
    try { res = await fetch(`scores/${name}`, { cache: 'no-cache' }); } catch { throw new Error('No internet. Try again when you are online.'); }
    if (!res.ok) throw new Error('That score is not here any more.');
    return res;
  }
  async open(name) {
    const data = new Uint8Array(await (await this.file(name)).arrayBuffer());
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, this.key, data.slice(12));
  }
  async json(name) { return JSON.parse(new TextDecoder().decode(await this.open(name))); }
  async use(raw) {
    this.key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    try { this.list = await this.json('index.bin'); } catch (e) {
      this.key = null;
      throw e.name === 'OperationError' ? new Error('That password did not open it. Check capital letters and spaces.') : e;
    }
  }
  async ready() {
    if (this.list) return true;
    const saved = store.get();
    if (!saved) return false;
    try { await this.use(b64(saved)); return true; }
    catch { return false; }
  }
  async unlock(password) {
    const lock = await (await this.file('lock.json')).json();
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.trim()), 'PBKDF2', false, ['deriveBits']);
    const raw = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64(lock.salt), iterations: lock.rounds }, base, 256));
    await this.use(raw);
    store.set(btoa(String.fromCharCode(...raw)));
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
