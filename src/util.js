// Shared server helpers.

let lastT = 0, seq = 0;
export function newId() {
  const t = Date.now();
  if (t === lastT) seq++; else { lastT = t; seq = 0; }
  return (t * 1024 + (seq % 1024)).toString(36).padStart(11, '0');
}
export function code(n = 8) {
  const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(n));
  return [...r].map(x => a[x % a.length]).join('');
}
export function token() {
  const r = crypto.getRandomValues(new Uint8Array(32));
  return [...r].map(x => x.toString(16).padStart(2, '0')).join('');
}
export function hex(buf) { return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join(''); }
export async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}
export function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export const bad = (m) => { throw new HttpError(400, m); };
export const forbid = (m = 'Not allowed') => { throw new HttpError(403, m); };
export const missing = (m = 'Not found') => { throw new HttpError(404, m); };
export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
export const str = (v, max, field) => {
  if (typeof v !== 'string') bad(`${field} is required`);
  v = v.trim();
  if (!v) bad(`${field} is required`);
  if (v.length > max) bad(`${field} is too long (max ${max})`);
  return v;
};


// Id for a point in time (for before:/after: filters).
export const idAt = (t) => (Math.floor(t) * 1024).toString(36).padStart(11, '0');
export const timeOf = (id) => Math.floor(parseInt(id, 36) / 1024);
