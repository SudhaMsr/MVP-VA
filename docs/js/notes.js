// Spoken memory notes ("remember I put my keys in the drawer") and the crossing helper.
// Notes are kept on the phone only (localStorage). Pure logic, no browser needed.
export class NoteStore {
  constructor(storage = (typeof localStorage !== 'undefined' ? localStorage : null), key = 'va.notes') { this.storage = storage; this.key = key; this.mem = []; }
  _load() { try { const r = this.storage && this.storage.getItem(this.key); if (r) return JSON.parse(r); } catch (_) { /* unavailable */ } return [...this.mem]; }
  add(text, now = Date.now()) {
    const t = String(text || '').trim().replace(/[.!?]+$/, '');
    if (!t) return null;
    const all = this._load(); all.push({ text: t, at: now }); const keep = all.slice(-30);
    this.mem = keep;
    let persisted = false;
    try { if (this.storage) { this.storage.setItem(this.key, JSON.stringify(keep)); persisted = true; } } catch (_) { /* memory only */ }
    return { text: t, persisted };
  }
  list() { return this._load(); }
  // Notes that mention the thing asked about, newest first. Words like "my" and "the" are ignored.
  find(query) {
    const words = String(query || '').toLowerCase().split(/\W+/).filter((w) => w.length > 2 && !['the', 'did', 'where', 'are', 'was', 'what', 'put', 'my', 'and'].includes(w));
    if (!words.length) return [];
    return this._load().filter((n) => words.some((w) => n.text.toLowerCase().includes(w))).reverse();
  }
  clear() { this.mem = []; try { if (this.storage) this.storage.removeItem(this.key); } catch (_) { /* ignore */ } }
}
