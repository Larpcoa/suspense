import { Core } from './core.js';
import { signUrl } from './features.js';
export { Core };

const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', ...h } });

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/api/gifs') return gifs(url, env, ctx);
    if (p.startsWith('/p/')) return imageProxy(req, url, env, ctx);
    if (p === '/api/ice') return ice(env);
    if (p === '/api/config') return json({ gifs: env.KLIPY_KEY ? 'klipy' : env.GIPHY_KEY ? 'giphy' : null });
    if (p.startsWith('/api/') || p === '/ws' || p.startsWith('/f/') || p.startsWith('/e/')) {
      const stub = env.CORE.get(env.CORE.idFromName('core'));
      if (req.method === 'GET' && (p.startsWith('/f/') || p.startsWith('/e/'))) {
        const cache = caches.default;
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await stub.fetch(req);
        if (res.ok) ctx.waitUntil(cache.put(req, res.clone()));
        return res;
      }
      return stub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};

// ---------- GIF search (KLIPY, with GIPHY as an alternative) ----------
function pick(o, ...keys) { for (const k of keys) if (o && o[k]) return o[k]; return null; }

function normKlipy(item) {
  const f = item.file || {};
  const size = pick(f, 'sm', 'md', 'xs', 'hd');
  const big = pick(f, 'md', 'hd', 'sm');
  if (!size || !big) return null;
  const gif = pick(size, 'gif', 'webp');
  const mp4 = big.mp4 || size.mp4 || null;
  const full = big.gif || big.webp || gif;
  if (!gif) return null;
  return {
    id: String(item.id || item.slug),
    title: item.title || '',
    preview: gif.url, previewMp4: (size.mp4 && size.mp4.url) || null,
    url: full.url, mp4: mp4 && mp4.url, w: +(full.width || gif.width) || 0, h: +(full.height || gif.height) || 0,
    src: 'klipy',
  };
}
function normGiphy(g) {
  const fw = g.images && g.images.fixed_width;
  const orig = (g.images && (g.images.downsized_medium || g.images.original)) || fw;
  if (!fw) return null;
  return { id: g.id, title: g.title || '', preview: fw.url, previewMp4: fw.mp4 || null, url: orig.url || fw.url, mp4: (g.images.original && g.images.original.mp4) || fw.mp4 || null, w: +orig.width || +fw.width, h: +orig.height || +fw.height, src: 'giphy' };
}

async function gifs(url, env, ctx) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 50);
  const page = Math.max(1, Math.min(20, parseInt(url.searchParams.get('page')) || 1));
  const cust = (url.searchParams.get('cid') || 'anon').replace(/[^a-zA-Z0-9]/g, '').slice(0, 32) || 'anon';
  const cache = caches.default;
  const key = new Request(`https://gif-cache.local/${env.KLIPY_KEY ? 'k' : 'g'}/${page}/${encodeURIComponent(q.toLowerCase())}`);
  const hit = await cache.match(key);
  if (hit) return hit;
  let out;
  try {
    if (env.KLIPY_KEY) {
      const base = `https://api.klipy.com/api/v1/${env.KLIPY_KEY}/gifs/${q ? 'search' : 'trending'}`;
      const qs = new URLSearchParams({ page, per_page: 30, customer_id: cust, content_filter: 'medium', locale: 'us' });
      if (q) qs.set('q', q);
      const r = await fetch(`${base}?${qs}`);
      const d = await r.json();
      const data = d.data || {};
      const list = Array.isArray(data) ? data : (data.data || []);
      out = { results: list.map(normKlipy).filter(Boolean), more: !!(data.has_next ?? list.length >= 30), provider: 'klipy' };
    } else if (env.GIPHY_KEY) {
      const qs = new URLSearchParams({ api_key: env.GIPHY_KEY, limit: 30, offset: (page - 1) * 30, rating: 'pg-13' });
      if (q) qs.set('q', q);
      const r = await fetch(`https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}?${qs}`);
      const d = await r.json();
      out = { results: (d.data || []).map(normGiphy).filter(Boolean), more: (d.pagination?.offset ?? 0) + 30 < (d.pagination?.total_count ?? 0), provider: 'giphy' };
    } else {
      return json({ results: [], more: false, provider: null, error: 'GIFs aren\'t connected yet' });
    }
  } catch (e) {
    return json({ results: [], more: false, error: 'GIF search is having a moment' }, 502);
  }
  const res = json(out, 200, { 'cache-control': 'public, max-age=600' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// ---------- ICE servers for calls ----------
async function ice(env) {
  const servers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  if (env.TURN_KEY_ID && env.TURN_KEY_TOKEN) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: 'POST', headers: { authorization: `Bearer ${env.TURN_KEY_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }),
      });
      const d = await r.json();
      if (d.iceServers) return json({ iceServers: d.iceServers });
    } catch {}
  }
  return json({ iceServers: servers });
}

// ---------- image proxy for link previews (signed URLs only) ----------
async function imageProxy(req, url, env, ctx) {
  const sig = url.pathname.split('/')[2] || '';
  const target = url.searchParams.get('u') || '';
  if (!target || sig !== await signUrl(env.PROXY_KEY, target)) return new Response('Forbidden', { status: 403 });
  const cache = caches.default;
  const key = new Request(`https://img-proxy.local/${sig}`);
  const hit = await cache.match(key);
  if (hit) return hit;
  let r;
  try { r = await fetch(target, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; SuspenseBot/1.0)', accept: 'image/avif,image/webp,image/*' }, cf: { cacheTtl: 86400 } }); }
  catch { return new Response('Not found', { status: 404 }); }
  const type = (r.headers.get('content-type') || '').toLowerCase();
  const len = +r.headers.get('content-length') || 0;
  if (!r.ok || !/^image\/(png|jpe?g|gif|webp|avif)/.test(type) || len > 10e6) return new Response('Not found', { status: 404 });
  const res = new Response(r.body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
