// Popovers, menus, modals, avatars, profile cards, lightbox.
import { h, icon, initials, clear, toast } from './util.js';
import { fileUrl } from './api.js';
import { S, user } from './state.js';

const layer = () => document.getElementById('layer');

// ---------- popover ----------
let current = null;
export function closePop() {
  if (!current) return;
  const c = current;
  current = null;
  c.el.classList.add('out');
  setTimeout(() => c.el.remove(), 130);
  document.removeEventListener('pointerdown', c.outside, true);
  document.removeEventListener('keydown', c.key, true);
  window.removeEventListener('resize', c.close);
  if (c.anchor && c.anchor.classList) c.anchor.closest('.msg')?.classList.remove('tools-open');
  if (c.onClose) c.onClose();
}
export function popover(anchor, content, opts = {}) {
  closePop();
  const el = h('div.pop' + (opts.cls ? '.' + opts.cls : ''), null, content);
  layer().append(el);
  const place = () => {
    const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 };
    const w = el.offsetWidth, ht = el.offsetHeight, vw = innerWidth, vh = innerHeight, m = 8;
    const p = opts.place || 'bottom-start';
    let x, y;
    if (p.startsWith('right')) { x = r.right + m; y = r.top; }
    else if (p.startsWith('left')) { x = r.left - w - m; y = r.top; }
    else {
      y = p.startsWith('top') ? r.top - ht - m : r.bottom + m;
      x = p.endsWith('end') ? r.right - w : r.left;
      if (p.startsWith('top') && y < m) y = r.bottom + m;
      if (p.startsWith('bottom') && y + ht > vh - m) y = r.top - ht - m;
    }
    x = Math.max(m, Math.min(x, vw - w - m));
    y = Math.max(m, Math.min(y, vh - ht - m));
    const ox = Math.max(0, Math.min(w, (r.left + r.width / 2) - x)), oy = y + ht / 2 < r.top + r.height / 2 ? ht : 0;
    el.style.setProperty('--origin', `${p.startsWith('right') ? 0 : p.startsWith('left') ? w : ox}px ${p.startsWith('right') || p.startsWith('left') ? Math.max(0, Math.min(ht, r.top + r.height / 2 - y)) : oy}px`);
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  };
  place();
  const c = {
    el, anchor, onClose: opts.onClose,
    outside: (e) => { if (!el.contains(e.target) && !(anchor.contains && anchor.contains(e.target))) closePop(); },
    key: (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePop(); } },
    close: () => closePop(),
  };
  current = c;
  if (anchor.closest) anchor.closest('.msg')?.classList.add('tools-open');
  setTimeout(() => {
    document.addEventListener('pointerdown', c.outside, true);
    document.addEventListener('keydown', c.key, true);
    window.addEventListener('resize', c.close);
  });
  new ResizeObserver(place).observe(el);
  return el;
}

export function menu(anchor, items, opts = {}) {
  const el = h('div.menu');
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { el.append(h('hr')); continue; }
    el.append(h('button' + (it.danger ? '.danger' : ''), { onclick: () => { closePop(); it.run(); } }, h('span', null, it.label), it.icon ? icon(it.icon, 'sm') : null));
  }
  return popover(anchor, el, { place: opts.place || 'bottom-start' });
}

// ---------- modal ----------
export function modal(build, opts = {}) {
  const scrim = h('div.scrim');
  const box = h('div.modal' + (opts.wide ? '.wide' : '') + (opts.xl ? '.xl' : ''), { role: 'dialog', 'aria-modal': 'true' });
  scrim.append(box);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    scrim.classList.add('out');
    setTimeout(() => scrim.remove(), 170);
    document.removeEventListener('keydown', key, true);
    opts.onClose && opts.onClose();
  };
  const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.pop:not(.out)')) { e.stopPropagation(); close(); } };
  scrim.addEventListener('pointerdown', (e) => { if (e.target === scrim) scrim.dataset.down = '1'; });
  scrim.addEventListener('click', (e) => { if (e.target === scrim && scrim.dataset.down) close(); delete scrim.dataset.down; });
  document.addEventListener('keydown', key, true);
  box.append(build(close));
  layer().append(scrim);
  setTimeout(() => { const i = box.querySelector('input:not([type=file]):not([type=radio]), textarea'); if (i) i.focus(); }, 30);
  return close;
}

// A simple form modal: fields + submit handler that may throw to show an error.
export function formModal({ title, lead, fields, submit, cta = 'Save', danger, extra, wide }) {
  return modal((close) => {
    const err = h('div.err', { style: { display: 'none' } });
    const btn = h('button.btn' + (danger ? '.danger' : '.primary'), { type: 'submit' }, cta);
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        err.style.display = 'none';
        try { await submit(form, close); }
        catch (x) { err.textContent = x.message; err.style.display = 'block'; }
        finally { btn.disabled = false; }
      },
    },
    h('div.modal-body', null, h('h2', null, title), lead ? h('p.lead', null, lead) : null, fields, err),
    h('div.modal-foot', null, extra || null, h('button.btn.link', { type: 'button', onclick: close }, 'Cancel'), btn));
    return form;
  }, { wide });
}

export function confirmModal(title, text, cta, run) {
  return formModal({ title, lead: text, fields: null, cta, danger: true, submit: async (f, close) => { await run(); close(); } });
}

// ---------- avatar ----------
export function avatar(uid, size = 40, opts = {}) {
  const u = user(uid);
  const face = h('div.face', { style: { background: u.avatar ? 'var(--bg-raise)' : u.color, fontSize: Math.round(size * 0.38) + 'px' } },
    u.avatar ? h('img', { src: fileUrl(u.avatar), alt: '', loading: 'lazy', draggable: false }) : initials(u.display || u.name));
  const el = h('div.av', { style: { width: size + 'px', height: size + 'px' }, dataset: { uid } }, face);
  if (opts.status) {
    el.append(h('i.dot.' + presenceClass(uid), { style: opts.ring ? { '--ring': opts.ring } : null }));
    if (opts.ring) el.style.setProperty('--ring', opts.ring);
  }
  return el;
}

export function presenceClass(uid) {
  if (S.me && uid === S.me.id) return { idle: 'idle', dnd: 'dnd', invisible: 'off' }[S.me.presence] || 'on';
  if (!S.online.has(uid)) return 'off';
  const p = user(uid).presence;
  return p === 'idle' ? 'idle' : p === 'dnd' ? 'dnd' : 'on';
}

export function serverIcon(s, size = 44) {
  if (s.icon) return h('img', { src: fileUrl(s.icon), alt: s.name, draggable: false });
  return document.createTextNode(initials(s.name));
}

// ---------- profile card ----------
let profileActions = null;
export function setProfileActions(fn) { profileActions = fn; }
export function profileCard(anchor, uid, place = 'right-start') {
  const u = user(uid);
  const card = h('div.profile', null,
    h('div.banner', { style: { background: u.color } }),
    h('div.inner', null,
      avatar(uid, 76, { status: true, ring: 'var(--bg-pop)' }),
      h('h3', null, u.display),
      h('div.handle', null, '@' + u.name),
      (u.status || u.semoji) ? h('div.status', null, u.semoji ? h('span.semoji', { html: /^<a?:/.test(u.semoji) ? `<img class="cemoji" src="/e/${u.semoji.split(':')[2].replace('>', '')}">` : u.semoji.replace(/[<>&]/g, '') }) : null, u.status || '') : null,
      u.bio ? h('div.bio', null, u.bio) : null,
      profileActions ? profileActions(uid) : null));
  popover(anchor, card, { place });
}

// ---------- lightbox ----------
export function lightbox(src, kind, name) {
  const media = kind === 'video' ? h('video', { src, controls: true, autoplay: true }) : h('img', { src, alt: name || '' });
  const shut = () => { lb.classList.add('out'); setTimeout(() => lb.remove(), 170); document.removeEventListener('keydown', key); };
  const lb = h('div.lightbox', { onclick: (e) => { if (e.target === lb) shut(); } }, media, h('a', { href: src, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, 'Open original'));
  const key = (e) => { if (e.key === 'Escape') shut(); };
  document.addEventListener('keydown', key);
  document.body.append(lb);
}

export function pickFile(accept, multiple) {
  return new Promise((res) => {
    const i = h('input', { type: 'file', accept: accept || '', multiple: !!multiple, style: { display: 'none' } });
    i.onchange = () => { res([...i.files]); i.remove(); };
    document.body.append(i);
    i.click();
  });
}
