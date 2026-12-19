// Boot: auth screen, invite landing, then the app.
import { h, clear, logo, toast } from './util.js';
import { api, getToken, setToken, Socket, fileUrl } from './api.js';
import { S, apply, on } from './state.js';
import { startApp, navigate } from './app.js';
import { initGifs, loadEmoji } from './pickers.js';
import { parseInvite } from './modals.js';
import { applyLook } from './look.js';

applyLook();

const root = document.getElementById('root');
const inviteCode = (() => { const m = /^\/invite\/([A-Za-z0-9]{6,12})\/?$/.exec(location.pathname); return m ? m[1] : null; })();
if (inviteCode) sessionStorage.setItem('suspense.invite', inviteCode);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

const addingAccount = location.pathname === '/login' && new URLSearchParams(location.search).has('add');
if (location.pathname === '/login' && (!getToken() || addingAccount)) authScreen(addingAccount);
else if (!getToken()) startGuest();
else boot();

async function startGuest() {
  bootScreen();
  try {
    const r = await api('POST', '/guest');
    setToken(r.token);
    boot();
  } catch {
    authScreen();
  }
}

function bootScreen() {
  clear(root);
  root.append(h('div.boot', null, logo(true)));
}

function boot() {
  bootScreen();
  let started = false;
  let banner = null, bannerT = null;
  const sock = new Socket((m) => {
    apply(m);
    if (m.t === 'ready' && !started) {
      started = true;
      loadEmoji();
      initGifs();
      const pending = sessionStorage.getItem('suspense.invite');
      if (pending) invitePage(pending, sock);
      else startApp(sock);
    }
  }, (state) => {
    S.connected = state === 'open';
    clearTimeout(bannerT);
    if (state === 'open') { if (banner) banner.remove(); banner = null; }
    else if (!banner) bannerT = setTimeout(() => { banner = h('div.conn', null, 'Reconnecting…'); document.body.append(banner); }, 1500);
  });
}

// ---------- invite landing ----------
async function invitePage(code, sock) {
  clear(root);
  let info;
  try { info = await api('GET', '/invites/' + code); }
  catch (x) {
    sessionStorage.removeItem('suspense.invite');
    root.append(h('div.invite-page', null, h('div.invite-card', null, h('h2', null, 'Invite not found'), h('p', { style: { marginBottom: '20px' } }, x.message),
      h('button.btn.primary', { onclick: () => { history.replaceState(null, '', '/'); startApp(sock); } }, 'Continue'))));
    return;
  }
  const s = info.server;
  const btn = h('button.btn.primary', {
    onclick: async () => {
      btn.disabled = true;
      try {
        const srv = await api('POST', '/invites/' + code);
        sessionStorage.removeItem('suspense.invite');
        // the 'server' socket event may land after this, so wait briefly for it
        const t0 = Date.now();
        while (!S.servers.has(srv.id) && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 60));
        history.replaceState(null, '', `/s/${srv.id}`);
        startApp(sock);
      } catch (x) { toast(x.message, true); btn.disabled = false; }
    },
  }, info.joined ? 'Open server' : 'Accept invite');
  root.append(h('div.invite-page', null, h('div.invite-card', null,
    h('div.sicon', null, s.icon ? h('img', { src: fileUrl(s.icon) }) : s.name.slice(0, 2)),
    h('p', null, `${info.inviter ? info.inviter.display : 'Someone'} invited you to join`),
    h('h2', null, s.name),
    h('div.stats', null, h('span', null, h('i'), `${info.online} online`), h('span', null, h('i.grey'), `${info.members} member${info.members === 1 ? '' : 's'}`)),
    btn,
    h('button.btn.link', { style: { marginTop: '10px', width: '100%' }, onclick: () => { sessionStorage.removeItem('suspense.invite'); history.replaceState(null, '', '/'); startApp(sock); } }, 'Not now'))));
}

// ---------- two-factor step ----------
function mfaStep(ticket, adding) {
  const formBox = document.querySelector('.auth-form');
  clear(formBox);
  const code = h('input.input.code-in', { inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 10, required: true, placeholder: '123456' });
  const err = h('div.err', { style: { display: 'none' } });
  const btn = h('button.btn.primary', { type: 'submit' }, 'Sign in');
  formBox.append(h('form.view-enter', { onsubmit: async (e) => {
    e.preventDefault();
    btn.disabled = true; err.style.display = 'none';
    try {
      const r = await api('POST', '/login/mfa', { ticket, code: code.value });
      setToken(r.token);
      localStorage.setItem('suspense.hasAccount', '1');
      if (location.pathname === '/login') history.replaceState(null, '', '/');
      if (adding) { location.href = '/'; return; }
      boot();
    } catch (x) { err.textContent = x.message; err.style.display = 'block'; btn.disabled = false; code.select(); }
  } },
  h('div.auth-brand', null, logo(), 'Suspense'),
  h('h1', null, 'Two-factor code'),
  h('p.dim.auth-sub', null, 'From your authenticator app, or a backup code.'),
  h('label.field', null, h('span', null, 'Code'), code), err, btn,
  h('button.btn.link', { type: 'button', style: { marginTop: '6px', width: '100%' }, onclick: () => authScreen(adding) }, 'Back')));
  code.focus();
}

// ---------- sign in / sign up ----------
async function authScreen(adding) {
  let mode = adding ? 'login' : 'signup';
  let inviteInfo = null;
  const pending = sessionStorage.getItem('suspense.invite');
  if (pending) { try { inviteInfo = await api('GET', '/invites/' + pending); } catch {} }
  if (localStorage.getItem('suspense.hasAccount')) mode = 'login';
  const formBox = h('div.auth-form');
  clear(root);
  root.append(h('div.auth', null, formBox));

  const draw = () => {
    clear(formBox);
    const name = h('input.input', { autocomplete: 'username', autocapitalize: 'off', spellcheck: false, required: true, maxLength: 24, placeholder: '' });
    const display = h('input.input', { autocomplete: 'nickname', maxLength: 32, placeholder: '' });
    const pass = h('input.input', { type: 'password', autocomplete: mode === 'signup' ? 'new-password' : 'current-password', required: true, minLength: mode === 'signup' ? 8 : 1 });
    const err = h('div.err', { style: { display: 'none' } });
    const btn = h('button.btn.primary', { type: 'submit' }, mode === 'signup' ? 'Create account' : 'Sign in');
    if (mode === 'signup') name.addEventListener('input', () => { name.value = name.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''); });
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        err.style.display = 'none';
        try {
          const r = await api('POST', mode === 'signup' ? '/register' : '/login', { name: name.value, password: pass.value, display: display.value });
          if (r.mfa) { mfaStep(r.ticket, adding); return; }
          setToken(r.token);
          localStorage.setItem('suspense.hasAccount', '1');
          if (location.pathname === '/login') history.replaceState(null, '', '/');
          if (adding) { location.href = '/'; return; }
          boot();
        } catch (x) {
          err.textContent = x.message;
          err.style.display = 'block';
          btn.disabled = false;
        }
      },
    },
    h('div.auth-brand', null, logo(), 'Suspense'),
    h('h1', null, mode === 'signup' ? 'Create account' : 'Sign in'),
    inviteInfo ? h('p.invited', null, `Invited to ${inviteInfo.server.name}`) : null,
    h('label.field', null, h('span', null, 'Username'), name),
    mode === 'signup' ? h('label.field', null, h('span', null, 'Display name'), display) : null,
    h('label.field', null, h('span', null, 'Password'), pass),
    err, btn,
    adding ? h('button.btn.link', { type: 'button', style: { marginTop: '6px', width: '100%' }, onclick: () => { const a = JSON.parse(localStorage.getItem('suspense.accounts') || '[]')[0]; if (a) setToken(a.token); location.href = '/'; } }, 'Back') : null,
    h('div.swap', null, mode === 'signup' ? 'Already have an account? ' : 'New here? ',
      h('button', { type: 'button', onclick: () => { mode = mode === 'signup' ? 'login' : 'signup'; draw(); } }, mode === 'signup' ? 'Sign in' : 'Create an account')));
    formBox.append(form);
    name.focus();
  };
  draw();
}
