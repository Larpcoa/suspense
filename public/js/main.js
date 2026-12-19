// Boot: auth screen, invite landing, then the app.
import { h, clear, logo, toast, icon } from './util.js';
import { api, getToken, setToken, Socket, fileUrl } from './api.js';
import { S, apply, on } from './state.js';
import { startApp, navigate } from './app.js';
import { initGifs, loadEmoji } from './pickers.js';
import { parseInvite } from './modals.js';
import { applyLook } from './look.js';
import * as X from './e2e.js';
import { startExpiry } from './secure.js';
X.bindState(S);

applyLook();

const root = document.getElementById('root');
const inviteCode = (() => { const m = /^\/invite\/([A-Za-z0-9]{6,12})\/?$/.exec(location.pathname); return m ? m[1] : null; })();
if (inviteCode) sessionStorage.setItem('suspense.invite', inviteCode);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// coming back from Google sign-in
const hashArgs = new URLSearchParams(location.hash.slice(1));
if (hashArgs.get('token')) { setToken(hashArgs.get('token')); localStorage.setItem('suspense.hasAccount', '1'); history.replaceState(null, '', '/'); }
const authError = hashArgs.get('error');
if (authError) history.replaceState(null, '', '/login');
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
      X.init(S.me);
      startExpiry(apply);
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
  let providers = {};
  try { providers = await api('GET', '/auth/providers'); } catch {}
  const soon = (what) => toast(`${what} sign-in is coming soon`);
  const alt = () => h('div.auth-alt', null,
    h('div.auth-or', null, h('span', null, 'or')),
    h('button.btn.auth-provider', { type: 'button', onclick: () => providers.google ? (location.href = '/api/auth/google') : soon('Google') }, googleMark(), 'Continue with Google'),
    h('button.btn.auth-provider', { type: 'button', onclick: () => providers.phone ? phoneStep(adding) : soon('Phone') }, icon('phone', 'sm'), 'Continue with phone'));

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
    alt(),
    adding ? h('button.btn.link', { type: 'button', style: { marginTop: '6px', width: '100%' }, onclick: () => { const a = JSON.parse(localStorage.getItem('suspense.accounts') || '[]')[0]; if (a) setToken(a.token); location.href = '/'; } }, 'Back') : null,
    h('div.swap', null, mode === 'signup' ? 'Already have an account? ' : 'New here? ',
      h('button', { type: 'button', onclick: () => { mode = mode === 'signup' ? 'login' : 'signup'; draw(); } }, mode === 'signup' ? 'Sign in' : 'Create an account')));
    formBox.append(form);
    if (authError) { err.textContent = authError; err.style.display = 'block'; }
    name.focus();
  };
  draw();
}

function googleMark() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '16'); s.setAttribute('height', '16');
  s.innerHTML = '<path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9"/>';
  return s;
}

// ---------- phone sign-in ----------
function phoneStep(adding) {
  const formBox = document.querySelector('.auth-form');
  clear(formBox);
  let sent = false;
  const phone = h('input.input', { type: 'tel', autocomplete: 'tel', placeholder: '+1 415 555 0123', required: true });
  const code = h('input.input.code-in', { inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 10, placeholder: '123456' });
  const codeField = h('label.field', { style: { display: 'none' } }, h('span', null, 'Code'), code);
  const err = h('div.err', { style: { display: 'none' } });
  const btn = h('button.btn.primary', { type: 'submit' }, 'Text me a code');
  formBox.append(h('form.view-enter', { onsubmit: async (e) => {
    e.preventDefault();
    btn.disabled = true; err.style.display = 'none';
    try {
      if (!sent) {
        await api('POST', '/auth/phone', { phone: phone.value });
        sent = true; phone.disabled = true; codeField.style.display = ''; btn.textContent = 'Sign in'; code.focus();
      } else {
        const r = await api('POST', '/auth/phone', { phone: phone.value, code: code.value });
        setToken(r.token);
        localStorage.setItem('suspense.hasAccount', '1');
        if (location.pathname === '/login') history.replaceState(null, '', '/');
        if (adding) { location.href = '/'; return; }
        boot();
      }
    } catch (x) { err.textContent = x.message; err.style.display = 'block'; }
    btn.disabled = false;
  } },
  h('div.auth-brand', null, logo(), 'Suspense'),
  h('h1', null, 'Your phone number'),
  h('label.field', null, h('span', null, 'Phone'), phone), codeField, err, btn,
  h('button.btn.link', { type: 'button', style: { marginTop: '6px', width: '100%' }, onclick: () => authScreen(adding) }, 'Back')));
  phone.focus();
}
