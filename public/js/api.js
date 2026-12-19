// REST + upload + websocket with reconnect.

let token = localStorage.getItem('suspense.token');
export const getToken = () => token;
export function setToken(t) {
  token = t;
  if (t) localStorage.setItem('suspense.token', t); else localStorage.removeItem('suspense.token');
}

export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// End-to-end encryption plugs in here (see e2e.js): outgoing message bodies
// are sealed before they leave and every response is decrypted on arrival.
let hooks = {};
export function setHooks(h) { hooks = h; }

export async function api(method, path, body) {
  if (hooks.outgoing && body && !path.startsWith('/keys') && !path.startsWith('/links') && !path.startsWith('/backup')) body = await hooks.outgoing(method, path, body);
  if (body && body._ch) { body = { ...body }; delete body._ch; }
  const res = await fetch('/api' + path, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    if (res.status === 401 && token && !path.startsWith('/login')) { setToken(null); location.reload(); }
    throw new ApiError(res.status, (data && data.error) || `Request failed (${res.status})`);
  }
  if (hooks.incoming && data && typeof data === 'object') { try { await hooks.incoming(data); } catch (x) { console.warn('decrypt', x); } }
  return data;
}

async function imageSize(file) {
  if (!file.type.startsWith('image/')) {
    if (file.type.startsWith('video/')) {
      return new Promise(res => {
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.onloadedmetadata = () => { res([v.videoWidth, v.videoHeight]); URL.revokeObjectURL(v.src); };
        v.onerror = () => res([0, 0]);
        v.src = URL.createObjectURL(file);
      });
    }
    return [0, 0];
  }
  try {
    const b = await createImageBitmap(file);
    const s = [b.width, b.height];
    b.close();
    return s;
  } catch { return [0, 0]; }
}

// XHR so we get upload progress.
export async function upload(file, onProgress, meta, chId) {
  const [w, h] = await imageSize(file);
  // in an encrypted chat the bytes are encrypted here and the key rides inside the message
  const sealed = chId && hooks.encryptUpload ? await hooks.encryptUpload(file, chId) : null;
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload');
    x.setRequestHeader('authorization', 'Bearer ' + token);
    if (sealed) {
      x.setRequestHeader('content-type', 'application/octet-stream');
      x.setRequestHeader('x-name', 'encrypted');
    } else {
      x.setRequestHeader('content-type', file.type || 'application/octet-stream');
      x.setRequestHeader('x-name', encodeURIComponent(file.name || 'file'));
      if (w) { x.setRequestHeader('x-w', w); x.setRequestHeader('x-h', h); }
      if (meta) x.setRequestHeader('x-meta', encodeURIComponent(JSON.stringify(meta)));
    }
    x.upload.onprogress = (e) => onProgress && e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      let d = null;
      try { d = JSON.parse(x.responseText); } catch {}
      if (x.status >= 200 && x.status < 300) {
        if (sealed && d) { hooks.remember(d.id, { ...sealed.info, w, h, ...(meta || {}) }); d.e2e = true; }
        resolve(d);
      }
      else reject(new ApiError(x.status, (d && d.error) || 'Upload failed'));
    };
    x.onerror = () => reject(new ApiError(0, 'Upload failed: network error'));
    x.send(sealed ? sealed.blob : file);
  });
}

export const fileUrl = (id, name = '') => (hooks.blobUrl && hooks.blobUrl(id)) || `/f/${id}/${encodeURIComponent(name)}`;
export const emojiUrl = (id) => `/e/${id}`;

// ---------- socket ----------
export class Socket {
  constructor(onMessage, onState) {
    this.onMessage = onMessage;
    this.onState = onState;
    this.tries = 0;
    this.closed = false;
    this.connect();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && (!this.ws || this.ws.readyState > 1)) this.connect();
    });
    window.addEventListener('online', () => { if (!this.ws || this.ws.readyState > 1) this.connect(); });
  }
  connect() {
    clearTimeout(this.retryT);
    if (this.ws) { try { this.ws.onclose = null; this.ws.close(); } catch {} }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`);
    this.ws = ws;
    ws.onopen = () => {
      this.tries = 0;
      this.onState('open');
      clearInterval(this.pingT);
      this.pingT = setInterval(() => this.send({ t: 'ping' }), 25000);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'pong') return;
      // events stay in order even when one has to wait for decryption
      this.q = (this.q || Promise.resolve()).then(async () => {
        if (hooks.incoming && m.t !== 'typing' && m.t !== 'rtc' && m.t !== 'presence') { try { await hooks.incoming(m); } catch {} }
        this.onMessage(m);
      });
    };
    ws.onclose = () => {
      clearInterval(this.pingT);
      if (this.closed) return;
      this.onState('closed');
      const delay = Math.min(15000, 600 * 2 ** this.tries++) + Math.random() * 400;
      this.retryT = setTimeout(() => this.connect(), delay);
    };
  }
  send(m) {
    if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; }
    return false;
  }
  close() { this.closed = true; try { this.ws.close(); } catch {} }
}
