// Profiles: the card, the full profile, the profile editor with a live
// preview, connections, rich presence and account switching.
import { h, icon, clear, toast, initials, copyText, fullDate } from './util.js';
import { api, upload, fileUrl, getToken, setToken } from './api.js';
import { S, user, displayName, nameStyle, rolesOf, avatarOf, FONT_STYLE } from './state.js';
import { popover, closePop, modal, formModal, pickFile, presenceClass } from './ui.js';
import { emojiGlyph } from './pickers.js';
import { decoration, DECOS, decoName, effectLayer, EFFECTS, effectName, PLATES, plateName, FONTS } from './cosmetics.js';

// ---------- shared bits ----------
const BADGES = {
  og: ['First 100', 'star', '#f59e0b'],
  early: ['Early supporter', 'sun', '#ff5a36'],
  founder: ['Server founder', 'crown', '#a78bfa'],
  verified: ['Verified connection', 'check', '#38bdf8'],
};
export function badgeRow(list) {
  if (!list || !list.length) return null;
  return h('div.badges', null, list.filter(b => BADGES[b]).map(b => h('span.badge', { title: BADGES[b][0], style: { '--bc': BADGES[b][2] } }, icon(BADGES[b][1], 'sm'))));
}
const VERB = { playing: 'Playing', listening: 'Listening to', watching: 'Watching', competing: 'Competing in', streaming: 'Streaming' };
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60; return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0'); };
export function activityCard(act) {
  if (!act) return null;
  const t = act.start ? h('span.act-time') : null;
  const tick = () => { if (!t) return; if (!t.isConnected && t.dataset.on) return clearInterval(iv); t.dataset.on = '1'; t.textContent = clock(Date.now() - act.start) + ' elapsed'; };
  const iv = t ? setInterval(tick, 1000) : null;
  tick();
  const name = act.url ? h('a', { href: act.url, target: '_blank', rel: 'noopener' }, act.name) : h('b', null, act.name);
  return h('div.act-card-p', null,
    h('div.act-k', null, VERB[act.k] || 'Playing'),
    h('div.act-row', null, h('span.act-ic', null, icon({ playing: 'bolt', listening: 'sound', watching: 'tv', competing: 'crown', streaming: 'screen' }[act.k] || 'bolt')),
      h('div.act-txt', null, name, act.details ? h('span', null, act.details) : null, act.state ? h('span', null, act.state) : null, t)));
}
export function activityLine(u) {
  const a = u && u.act;
  if (!a) return null;
  return h('span.act-line', null, icon({ listening: 'sound', watching: 'tv', streaming: 'screen' }[a.k] || 'bolt', 'sm'), h('span', null, `${VERB[a.k] || 'Playing'} `, h('b', null, a.name)));
}

function bannerOf(u) {
  const b = h('div.p-banner');
  if (u.banner) b.append(h('img', { src: typeof u.banner === 'string' && u.banner.startsWith('blob:') ? u.banner : fileUrl(u.banner), alt: '' }));
  else b.style.background = u.theme ? `linear-gradient(135deg, ${u.theme[0]}, ${u.theme[1]})` : u.color;
  return b;
}
function faceOf(u, size, pic) {
  const face = h('div.face', { style: { background: pic ? 'var(--bg-raise)' : u.color, fontSize: Math.round(size * 0.38) + 'px' } },
    pic ? h('img', { src: pic.startsWith && pic.startsWith('blob:') ? pic : fileUrl(pic), alt: '' }) : initials(u.display || u.name));
  const el = h('div.av', { style: { width: size + 'px', height: size + 'px' } }, face);
  if (u.deco) el.append(decoration(u.deco, size));
  return el;
}
function themeVars(el, u) {
  if (!u.theme) return;
  el.classList.add('themed');
  el.style.setProperty('--t1', u.theme[0]);
  el.style.setProperty('--t2', u.theme[1]);
}

// One card body, used by the popover and the editor preview.
function cardShell(u, { pic, status = true, sid, full, actions, preview } = {}) {
  const card = h('div.profile2');
  themeVars(card, u);
  const fx = u.effect ? effectLayer(u.effect, (u.id || 'x').charCodeAt(0)) : null;
  const av = faceOf(u, 84, pic);
  if (status && !preview) av.append(h('i.dot.' + presenceClass(u.id)));
  const name = h('h3', { style: nameStyle(null, u.id) }, preview ? u.display : displayName(u.id, sid));
  if (preview) Object.assign(name.style, previewName(u));
  const body = h('div.p-body', null,
    h('div.p-top', null, av, full ? badgeRow(full.badges) : null),
    h('div.p-name', null, name, u.pronouns ? h('span.pron', null, u.pronouns) : null),
    h('div.handle', null, '@' + u.name, (!preview && S.notes[u.id] && S.notes[u.id].nick) ? h('span.dim', null, ` · ${u.display}`) : null));
  if (u.status || u.semoji) body.append(h('div.p-status', null, u.semoji ? emojiGlyph(u.semoji) : null, u.status ? h('span', null, u.status) : null));
  if (u.act) body.append(activityCard(u.act));
  if (u.bio) body.append(h('div.p-sec', null, h('div.p-label', null, 'About me'), h('div.bio', null, u.bio)));
  card.append(bannerOf(u), body);
  if (fx) card.append(fx);
  return { card, body };
}
function previewName(u) {
  const ns = u.nstyle;
  const out = {};
  if (ns && FONT_STYLE[ns.f]) Object.assign(out, FONT_STYLE[ns.f]);
  if (ns && ns.g) Object.assign(out, { backgroundImage: `linear-gradient(90deg, ${ns.g[0]}, ${ns.g[1]})`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' });
  return out;
}

// ---------- the popover card ----------
let actionsFor = null;
export function setCardActions(fn) { actionsFor = fn; }
export function profileCard(anchor, uid, place = 'right-start') {
  const u = user(uid);
  const sid = S.route && S.route.sid;
  const s = sid ? S.servers.get(sid) : null;
  const { card, body } = cardShell(u, { pic: avatarOf(uid), sid });
  const extra = h('div.p-extra');
  body.append(extra);
  if (s && s.members.includes(uid)) {
    const roles = rolesOf(s, uid).filter(r => r.id !== s.id);
    if (roles.length) extra.append(h('div.p-sec', null, h('div.p-label', null, 'Roles'), h('div.p-roles', null, roles.map(r => h('span.role-chip', null, h('i', { style: { background: r.color || 'var(--text-3)' } }), r.name)))));
  }
  const note = noteBox(uid);
  if (uid !== S.me.id) body.append(note);
  if (actionsFor) { const a = actionsFor(uid); if (a) body.append(...[].concat(a).filter(Boolean)); }
  body.append(h('button.btn.link.p-full', { onclick: () => { closePop(); fullProfile(uid); } }, 'View full profile'));
  popover(anchor, card, { place, cls: 'pop-profile' });
  api('GET', `/users/${uid}/profile`).then((full) => {
    if (!card.isConnected) return;
    const top = card.querySelector('.p-top');
    const br = badgeRow(full.badges);
    if (br) top.append(br);
    const ms = full.mutualServers.length, mf = full.mutualFriends.length;
    if (full.links.length) extra.append(h('div.p-sec', null, h('div.p-label', null, 'Connections'), linkChips(full.links)));
    if (uid !== S.me.id && (ms || mf)) extra.append(h('button.p-mutual', { onclick: () => { closePop(); fullProfile(uid, ms ? 'servers' : 'friends'); } },
      [ms ? `${ms} mutual server${ms > 1 ? 's' : ''}` : null, mf ? `${mf} mutual friend${mf > 1 ? 's' : ''}` : null].filter(Boolean).join(' · '), icon('right', 'sm')));
  }).catch(() => {});
}

function noteBox(uid) {
  const n = S.notes[uid] || {};
  const ta = h('textarea.p-note', { rows: 1, maxLength: 256, placeholder: 'Click to add a note' }, n.note || '');
  const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.min(120, ta.scrollHeight) + 'px'; };
  ta.addEventListener('input', fit);
  setTimeout(fit);
  ta.addEventListener('blur', () => { if ((S.notes[uid] || {}).note !== ta.value.trim() && (ta.value.trim() || (S.notes[uid] || {}).note)) api('PUT', `/users/${uid}/note`, { note: ta.value }).catch(x => toast(x.message, true)); });
  return h('div.p-sec', null, h('div.p-label', null, 'Note'), ta);
}

const LINK = {
  github: ['GitHub', (v) => `https://github.com/${v}`], twitch: ['Twitch', (v) => `https://twitch.tv/${v}`], youtube: ['YouTube', (v) => `https://youtube.com/@${v}`],
  x: ['X', (v) => `https://x.com/${v}`], instagram: ['Instagram', (v) => `https://instagram.com/${v}`], tiktok: ['TikTok', (v) => `https://tiktok.com/@${v}`],
  reddit: ['Reddit', (v) => `https://reddit.com/user/${v}`], bluesky: ['Bluesky', (v) => `https://bsky.app/profile/${v}`], steam: ['Steam', (v) => `https://steamcommunity.com/id/${v}`],
  spotify: ['Spotify', (v) => `https://open.spotify.com/user/${v}`], xbox: ['Xbox', null], psn: ['PlayStation', null], website: ['Website', (v) => v],
};
function linkChips(links) {
  return h('div.p-links', null, links.map(l => {
    const [label, url] = LINK[l.t] || [l.t, null];
    const inner = [h('span.lk-t', null, label), h('span.lk-v', null, l.t === 'website' ? l.v.replace(/^https?:\/\//, '') : l.v), l.ok ? h('span.lk-ok', { title: 'Verified' }, icon('check', 'sm')) : null];
    return url ? h('a.lk', { href: url(l.v), target: '_blank', rel: 'noopener' }, ...inner) : h('button.lk', { onclick: () => copyText(l.v) }, ...inner);
  }));
}

// ---------- full profile ----------
export async function fullProfile(uid, start = 'about') {
  let full;
  try { full = await api('GET', `/users/${uid}/profile`); } catch (x) { toast(x.message, true); return; }
  for (const [id, uu] of Object.entries(full.users || {})) if (!S.users[id]) S.users[id] = uu;
  const u = user(uid);
  modal((close) => {
    const { card, body } = cardShell(u, { pic: u.avatar, full });
    card.classList.add('full');
    const tabs = h('div.p-tabs');
    const pane = h('div.p-pane');
    const T = [['about', 'About'], ...(full.mutualServers.length ? [['servers', `Mutual servers · ${full.mutualServers.length}`]] : []), ...(full.mutualFriends.length ? [['friends', `Mutual friends · ${full.mutualFriends.length}`]] : [])];
    const draw = (k) => {
      tabs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
      clear(pane);
      const box = h('div.view-enter');
      if (k === 'about') {
        box.append(h('div.p-sec', null, h('div.p-label', null, 'Member since'), h('div', null, fullDate(full.created))));
        if (full.links.length) box.append(h('div.p-sec', null, h('div.p-label', null, 'Connections'), linkChips(full.links)));
        if (uid !== S.me.id) {
          box.append(noteBox(uid));
          if (S.rel[uid] === 'friend') {
            const nk = h('input.input', { value: (S.notes[uid] || {}).nick || '', maxLength: 32, placeholder: u.display });
            nk.onchange = () => api('PUT', `/users/${uid}/note`, { nick: nk.value }).then(() => toast('Nickname saved')).catch(x => toast(x.message, true));
            box.append(h('div.p-sec', null, h('div.p-label', null, 'Friend nickname'), nk));
          }
        }
      } else if (k === 'servers') {
        for (const sid of full.mutualServers) {
          const s = S.servers.get(sid);
          if (!s) continue;
          box.append(h('button.p-li', { onclick: () => { close(); history.pushState(null, '', `/s/${sid}`); dispatchEvent(new PopStateEvent('popstate')); } },
            h('span.p-sic', null, s.icon ? h('img', { src: fileUrl(s.icon), alt: '' }) : initials(s.name)), h('span', null, s.name), s.nicks && s.nicks[uid] ? h('span.dim', null, s.nicks[uid]) : null));
        }
      } else {
        for (const f of full.mutualFriends) box.append(h('button.p-li', { onclick: () => { close(); fullProfile(f); } }, faceOf(user(f), 32, user(f).avatar), h('span', null, user(f).display)));
      }
      pane.append(box);
    };
    for (const [k, l] of T) tabs.append(h('button', { dataset: { k }, onclick: () => draw(k) }, l));
    body.append(tabs, pane);
    if (actionsFor && uid !== S.me.id) { const a = actionsFor(uid); if (a) body.append(...[].concat(a).filter(Boolean)); }
    draw(T.some(t => t[0] === start) ? start : 'about');
    return h('div.full-profile', null, card, h('button.icon-btn.p-close', { title: 'Close', onclick: close }, icon('x')));
  }, { wide: true });
}

// ---------- profile editor (settings) ----------
const PALETTE = ['#ff5a36', '#f59e0b', '#10b981', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899', '#f43f5e', '#111113', '#e4e4e7'];
export function profileEditor(extra) {
  const me = S.me;
  const d = {
    id: me.id, name: me.name, display: me.display, color: me.color, status: me.status, semoji: me.semoji, bio: me.bio || '', act: me.act,
    pronouns: me.pronouns || '', theme: me.theme, deco: me.deco, effect: me.effect, plate: me.plate, nstyle: me.nstyle, banner: me.banner,
  };
  let avatar = me.avatar, avatarShow = me.avatar, bannerShow = me.banner;
  const prev = h('div.pe-prev');
  const redraw = () => {
    clear(prev);
    const { card } = cardShell({ ...d, banner: bannerShow }, { pic: avatarShow, preview: true });
    prev.append(h('div.p-label', null, 'Preview'), card);
    if (d.plate) prev.append(h('div.p-label.pl2', null, 'Nameplate'), h('div.member.plate.plate-' + d.plate, null, faceOf(d, 32, avatarShow), h('span', { style: previewName(d) }, d.display)));
  };
  const field = (label, el) => h('label.field', null, h('span', null, label), el);
  const display = h('input.input', { value: d.display, maxLength: 32, oninput: () => { d.display = display.value || me.name; redraw(); } });
  const pronouns = h('input.input', { value: d.pronouns, maxLength: 40, placeholder: 'they/them', oninput: () => { d.pronouns = pronouns.value; redraw(); } });
  const bio = h('textarea.input', { maxLength: 300, rows: 3, oninput: () => { d.bio = bio.value; redraw(); } }, d.bio);
  const pick = async (accept) => { const [f] = await pickFile(accept); if (!f) return null; if (f.size > 8 * 1024 * 1024) { toast('Images are capped at 8 MB', true); return null; } return f; };
  const avBtns = h('div.pe-row', null,
    h('button.btn.small', { onclick: async () => { const f = await pick('image/png,image/jpeg,image/gif,image/webp'); if (!f) return; avatarShow = URL.createObjectURL(f); redraw(); try { avatar = (await upload(f)).id; } catch (x) { toast(x.message, true); } } }, 'Change avatar'),
    h('button.btn.small.link', { onclick: () => { avatar = null; avatarShow = null; redraw(); } }, 'Remove'));
  const bnBtns = h('div.pe-row', null,
    h('button.btn.small', { onclick: async () => { const f = await pick('image/png,image/jpeg,image/gif,image/webp'); if (!f) return; bannerShow = URL.createObjectURL(f); redraw(); try { d.banner = (await upload(f)).id; } catch (x) { toast(x.message, true); } } }, 'Change banner'),
    h('button.btn.small.link', { onclick: () => { d.banner = null; bannerShow = null; redraw(); } }, 'Remove'));
  // colors
  const swatches = (cur, onpick) => {
    const box = h('div.swatches');
    for (const c of PALETTE) box.append(h('button' + (c === cur ? '.on' : ''), { type: 'button', style: { background: c }, onclick: (e) => { box.querySelectorAll('button').forEach(x => x.classList.remove('on')); e.currentTarget.classList.add('on'); onpick(c); } }));
    const custom = h('input.color-in', { type: 'color', value: cur || '#ff5a36', oninput: () => { box.querySelectorAll('button').forEach(x => x.classList.remove('on')); onpick(custom.value); } });
    box.append(custom);
    return box;
  };
  const themeBox = h('div.pe-theme');
  const drawTheme = () => {
    clear(themeBox);
    themeBox.append(...[
      h('div.pe-row', null, h('span.dim', null, 'Top'), swatches(d.theme ? d.theme[0] : null, (c) => { const first = !d.theme; d.theme = [c, d.theme ? d.theme[1] : c]; redraw(); if (first) drawTheme(); })),
      h('div.pe-row', null, h('span.dim', null, 'Bottom'), swatches(d.theme ? d.theme[1] : null, (c) => { const first = !d.theme; d.theme = [d.theme ? d.theme[0] : c, c]; redraw(); if (first) drawTheme(); })),
      d.theme ? h('button.btn.small.link', { onclick: () => { d.theme = null; drawTheme(); redraw(); } }, 'Reset theme') : null].filter(Boolean));
  };
  drawTheme();
  // name style
  const fontSel = h('div.font-pick');
  const drawFonts = () => {
    clear(fontSel);
    for (const [k, l] of FONTS) fontSel.append(h('button' + (((d.nstyle && d.nstyle.f) || 'default') === k ? '.on' : ''), { type: 'button', style: previewName({ nstyle: { f: k } }), onclick: () => { d.nstyle = { ...(d.nstyle || {}), f: k }; drawFonts(); redraw(); } }, l));
  };
  drawFonts();
  const gradBox = h('div.pe-row', null,
    h('span.dim', null, 'Gradient'),
    h('input.color-in', { type: 'color', value: (d.nstyle && d.nstyle.g && d.nstyle.g[0]) || '#ff5a36', oninput: (e) => { d.nstyle = { ...(d.nstyle || {}), g: [e.target.value, (d.nstyle && d.nstyle.g && d.nstyle.g[1]) || '#f59e0b'] }; redraw(); } }),
    h('input.color-in', { type: 'color', value: (d.nstyle && d.nstyle.g && d.nstyle.g[1]) || '#f59e0b', oninput: (e) => { d.nstyle = { ...(d.nstyle || {}), g: [(d.nstyle && d.nstyle.g && d.nstyle.g[0]) || '#ff5a36', e.target.value] }; redraw(); } }),
    h('button.btn.small.link', { onclick: () => { if (d.nstyle) d.nstyle = { ...d.nstyle, g: null }; redraw(); } }, 'None'));
  // cosmetics
  const grid = (list, cur, label, render, onpick) => {
    const box = h('div.cos-grid');
    const draw = (sel) => {
      clear(box);
      box.append(h('button.cos' + (!sel ? '.on' : ''), { type: 'button', onclick: () => { onpick(null); draw(null); } }, h('span.cos-prev.none', null, icon('block')), h('span', null, 'None')));
      for (const k of list) box.append(h('button.cos' + (sel === k ? '.on' : ''), { type: 'button', onclick: () => { onpick(k); draw(k); } }, render(k), h('span', null, label(k))));
    };
    draw(cur);
    return box;
  };
  const decoGrid = grid(DECOS, d.deco, decoName, (k) => h('span.cos-prev', null, faceOf({ ...d, deco: k }, 44, avatarShow)), (k) => { d.deco = k; redraw(); });
  const fxGrid = grid(EFFECTS, d.effect, effectName, (k) => h('span.cos-prev.fxp', null, effectLayer(k, 3)), (k) => { d.effect = k; redraw(); });
  const plateGrid = grid(PLATES, d.plate, plateName, (k) => h('span.cos-prev.platep.plate.plate-' + k), (k) => { d.plate = k; redraw(); });
  const err = h('div.err');
  const save = h('button.btn.primary', { onclick: async () => {
    err.textContent = '';
    save.disabled = true;
    try {
      await api('PATCH', '/me', { display: d.display, bio: d.bio, avatar, banner: d.banner || null, pronouns: d.pronouns, theme: d.theme || null, deco: d.deco || null, effect: d.effect || null, plate: d.plate || null, nstyle: d.nstyle || null });
      toast('Profile saved');
    } catch (x) { err.textContent = x.message; }
    save.disabled = false;
  } }, 'Save profile');
  redraw();
  const form = h('div.pe-form', null,
    field('Display name', display), field('Pronouns', pronouns),
    h('div.field', null, h('span', null, 'Avatar'), avBtns),
    h('div.field', null, h('span', null, 'Banner'), bnBtns),
    field('About me', bio),
    h('h3', null, 'Profile theme'), themeBox,
    h('h3', null, 'Display name style'), fontSel, gradBox,
    h('h3', null, 'Avatar decoration'), decoGrid,
    h('h3', null, 'Profile effect'), fxGrid,
    h('h3', null, 'Nameplate'), plateGrid,
    extra || null,
    err, h('div.pe-save', null, save));
  return h('div.pe', null, h('h2', null, 'Profile'), h('div.pe-split', null, form, prev));
}

// ---------- connections ----------
export function connectionsPane() {
  const wrap = h('div', null, h('h2', null, 'Connections'));
  const list = h('div.conn-list');
  const add = h('div.conn-add');
  let links = [];
  const draw = () => {
    clear(list);
    for (const l of links) {
      const [label] = LINK[l.t] || [l.t];
      const row = h('div.conn', null, h('b', null, label), h('span.grow', null, l.v), l.ok ? h('span.lk-ok', { title: 'Verified' }, icon('check', 'sm'), 'Verified') : null);
      if (l.t === 'github' && !l.ok) row.append(h('div.conn-verify', null, h('span.dim', null, 'Prove it\'s yours: put '), h('code', { onclick: () => copyText(l.code) }, l.code), h('span.dim', null, ' in your GitHub bio, then '),
        h('button.btn.small', { onclick: async () => { try { links = (await api('POST', '/links/github/verify')).links; toast('GitHub verified'); draw(); } catch (x) { toast(x.message, true); } } }, 'Check')));
      row.append(h('label.conn-hide', { title: 'Hide on your profile' }, h('input', { type: 'checkbox', checked: !l.hide, onchange: async (e) => { links = (await api('PATCH', '/links/' + l.t, { hide: !e.target.checked })).links; } }), 'Show'),
        h('button.icon-btn', { title: 'Remove', onclick: async () => { links = (await api('DELETE', '/links/' + l.t)).links; draw(); } }, icon('x', 'sm')));
      list.append(row);
    }
    if (!links.length) list.append(h('p.dim', null, 'Nothing connected yet.'));
  };
  const type = h('select.input.sel', null, Object.entries(LINK).map(([k, [l]]) => h('option', { value: k }, l)));
  const val = h('input.input', { placeholder: 'username' });
  type.onchange = () => { val.placeholder = type.value === 'website' ? 'https://' : 'username'; };
  const go = async () => { try { links = (await api('PUT', '/links', { t: type.value, v: val.value })).links; val.value = ''; draw(); } catch (x) { toast(x.message, true); } };
  val.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  add.append(type, val, h('button.btn.primary', { onclick: go }, 'Add'));
  wrap.append(add, list);
  api('GET', '/links').then(r => { links = r.links; draw(); }).catch(() => {});
  return wrap;
}

// ---------- rich presence ----------
export function activityModal() {
  const a = S.me.act || {};
  const kinds = Object.keys(VERB);
  const k = h('select.input.sel', null, kinds.map(x => h('option', { value: x, selected: a.k === x }, VERB[x])));
  const name = h('input.input', { maxLength: 64, value: a.name || '', placeholder: 'Minecraft' });
  const det = h('input.input', { maxLength: 80, value: a.details || '', placeholder: 'Building a castle' });
  const st = h('input.input', { maxLength: 80, value: a.state || '', placeholder: 'Survival, day 41' });
  const url = h('input.input', { maxLength: 200, value: a.url || '', placeholder: 'https://twitch.tv/you' });
  const urlField = h('label.field', null, h('span', null, 'Stream link'), url);
  const showUrl = () => { urlField.style.display = k.value === 'streaming' ? '' : 'none'; };
  k.onchange = showUrl; showUrl();
  const dur = h('select.input.sel', null, [['0', 'Until I clear it'], ['30', '30 minutes'], ['60', '1 hour'], ['240', '4 hours'], ['1440', 'Today']].map(([v, l]) => h('option', { value: v }, l)));
  formModal({
    title: 'Activity',
    fields: [h('div.act-form', null, h('label.field', null, h('span', null, 'Doing'), k), h('label.field.grow', null, h('span', null, 'What'), name)),
      h('label.field', null, h('span', null, 'Details'), det), h('label.field', null, h('span', null, 'State'), st), urlField,
      h('label.field', null, h('span', null, 'Clear after'), dur)],
    extra: a.name ? h('button.btn.link', { type: 'button', onclick: (e) => { name.value = ''; e.currentTarget.closest('form').requestSubmit(); } }, 'Clear') : null,
    cta: 'Set',
    submit: async (f, close) => {
      if (!name.value.trim()) await api('PATCH', '/me', { act: null });
      else await api('PATCH', '/me', { act: { k: k.value, name: name.value, details: det.value, state: st.value, url: url.value, mins: +dur.value } });
      close();
    },
  });
}

// ---------- multiple accounts ----------
const ACC = 'suspense.accounts';
export function accounts() { try { return JSON.parse(localStorage.getItem(ACC) || '[]'); } catch { return []; } }
export function rememberAccount() {
  if (!S.me || S.me.guest) return;
  const list = accounts().filter(a => a.id !== S.me.id);
  list.unshift({ id: S.me.id, name: S.me.name, display: S.me.display, avatar: S.me.avatar, color: S.me.color, token: getToken() });
  localStorage.setItem(ACC, JSON.stringify(list.slice(0, 5)));
}
export function switchTo(a) { setToken(a.token); location.href = '/'; }
export function forgetAccount(id) { localStorage.setItem(ACC, JSON.stringify(accounts().filter(a => a.id !== id))); }
export function accountsMenu(anchor) {
  const box = h('div.menu.acct-menu');
  for (const a of accounts()) {
    const me = a.id === S.me.id;
    const face = h('div.av', { style: { width: '28px', height: '28px' } }, h('div.face', { style: { background: a.avatar ? 'var(--bg-raise)' : a.color, fontSize: '11px' } }, a.avatar ? h('img', { src: fileUrl(a.avatar), alt: '' }) : initials(a.display || a.name)));
    box.append(h('button' + (me ? '.on' : ''), { onclick: () => { closePop(); if (!me) switchTo(a); } }, face, h('span.grow', null, h('b', null, a.display), h('small', null, '@' + a.name)),
      me ? icon('check', 'sm') : h('span.acct-x', { title: 'Remove', onclick: (e) => { e.stopPropagation(); forgetAccount(a.id); e.currentTarget.closest('button').remove(); } }, icon('x', 'sm'))));
  }
  box.append(h('hr'), h('button', { onclick: () => { closePop(); rememberAccount(); location.href = '/login?add=1'; } }, h('span.grow', null, 'Add an account'), icon('userPlus', 'sm')));
  popover(anchor, box, { place: 'top-start' });
}
