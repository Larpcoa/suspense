// Message formatting: a small, safe subset of markdown.
// Everything is HTML-escaped first; rich bits are swapped in via placeholders.
import { esc } from './util.js';
import { emojiUrl } from './api.js';
import { user, S } from './state.js';

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}]/g;
const EMOJI_ONLY = /^(?:\s|\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f|<a?:\w+:[0-9a-z]{11}>)+$/u;

// ---------- syntax highlighting (small, language-family based) ----------
const KW = {
  js: 'async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield',
  py: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self print',
  c: 'auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false null nullptr class public private protected namespace using template typename new delete this virtual override fn let mut impl pub use mod match loop where trait enum struct func package import go defer chan map range type interface var return string int',
  sh: 'if then else elif fi for while do done case esac in function return echo exit export local set unset cd ls sudo source alias',
  sql: 'select from where and or not insert into values update set delete create table drop alter join left right inner outer on as group by order having limit offset null is distinct union',
};
const LANG = { js: 'js', javascript: 'js', ts: 'js', typescript: 'js', jsx: 'js', tsx: 'js', json: 'js', py: 'py', python: 'py', c: 'c', cpp: 'c', 'c++': 'c', cs: 'c', java: 'c', kotlin: 'c', rust: 'c', rs: 'c', go: 'c', swift: 'c', php: 'c', sh: 'sh', bash: 'sh', zsh: 'sh', shell: 'sh', sql: 'sql', lua: 'py', rb: 'py', ruby: 'py' };
const kwSets = {};
export function highlight(code, lang) {
  const fam = LANG[(lang || '').toLowerCase()];
  if (!fam && !/^(css|html|xml|svg|yaml|yml|toml|diff)$/i.test(lang || '')) return esc(code);
  if (/^diff$/i.test(lang)) return code.split('\n').map(l => `<span class="${l.startsWith('+') ? 'hl-add' : l.startsWith('-') ? 'hl-del' : l.startsWith('@@') ? 'hl-meta' : ''}">${esc(l)}</span>`).join('\n');
  if (/^(html|xml|svg)$/i.test(lang)) return esc(code).replace(/(&lt;\/?)([\w-]+)/g, '$1<span class="hl-kw">$2</span>').replace(/([\w-]+)=(&quot;.*?&quot;|&#39;.*?&#39;)/g, '<span class="hl-attr">$1</span>=<span class="hl-str">$2</span>').replace(/(&lt;!--[\s\S]*?--&gt;)/g, '<span class="hl-com">$1</span>');
  if (/^css$/i.test(lang)) return esc(code).replace(/(\/\*[\s\S]*?\*\/)/g, '<span class="hl-com">$1</span>').replace(/([\w-]+)(\s*:)(?!\/)/g, '<span class="hl-attr">$1</span>$2').replace(/(#[0-9a-fA-F]{3,8}\b|\b\d+(\.\d+)?(px|rem|em|%|s|ms|vh|vw)?\b)/g, '<span class="hl-num">$1</span>');
  if (/^(ya?ml|toml)$/i.test(lang)) return esc(code).replace(/(#.*)$/gm, '<span class="hl-com">$1</span>').replace(/^(\s*[\w.-]+)(\s*[:=])/gm, '<span class="hl-attr">$1</span>$2');
  const kw = kwSets[fam] ||= new Set(KW[fam].split(' '));
  const lineCom = fam === 'py' || fam === 'sh' ? '#' : fam === 'sql' ? '--' : '//';
  const re = new RegExp([
    fam === 'py' ? '("""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\')' : '(\\/\\*[\\s\\S]*?\\*\\/)',
    '(' + lineCom.replace(/\//g, '\\/') + '.*)',
    '("(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`)',
    '(\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b|\\b0x[0-9a-f]+\\b)',
    '([A-Za-z_$][\\w$]*)(?=\\s*\\()',
    '([A-Za-z_$][\\w$]*)',
  ].join('|'), 'gi');
  let out = '', last = 0;
  for (const m of code.matchAll(re)) {
    out += esc(code.slice(last, m.index));
    last = m.index + m[0].length;
    const t = m[0];
    if (m[1]) out += `<span class="hl-${fam === 'py' ? 'str' : 'com'}">${esc(t)}</span>`;
    else if (m[2]) out += `<span class="hl-com">${esc(t)}</span>`;
    else if (m[3]) out += `<span class="hl-str">${esc(t)}</span>`;
    else if (m[4]) out += `<span class="hl-num">${esc(t)}</span>`;
    else if (m[5]) out += kw.has(fam === 'sql' ? t.toLowerCase() : t) ? `<span class="hl-kw">${esc(t)}</span>` : `<span class="hl-fn">${esc(t)}</span>`;
    else out += kw.has(fam === 'sql' ? t.toLowerCase() : t) ? `<span class="hl-kw">${esc(t)}</span>` : /^[A-Z]/.test(t) && fam !== 'sql' ? `<span class="hl-type">${esc(t)}</span>` : esc(t);
  }
  return out + esc(code.slice(last));
}

// ---------- timestamps: <t:unix:style> ----------
const TS = {
  t: { hour: 'numeric', minute: '2-digit' },
  T: { hour: 'numeric', minute: '2-digit', second: '2-digit' },
  d: { month: 'numeric', day: 'numeric', year: 'numeric' },
  D: { month: 'long', day: 'numeric', year: 'numeric' },
  f: { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' },
  F: { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' },
};
export function stamp(unix, style = 'f') {
  const d = new Date(unix * 1000);
  if (isNaN(d)) return '';
  if (style === 'R') {
    const diff = d - Date.now(), a = Math.abs(diff);
    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    for (const [lim, div, unit] of [[60e3, 1e3, 'second'], [3600e3, 60e3, 'minute'], [864e5, 3600e3, 'hour'], [2592e6, 864e5, 'day'], [31536e6, 2592e6, 'month'], [Infinity, 31536e6, 'year']]) if (a < lim) return rtf.format(Math.round(diff / div), unit);
  }
  return new Intl.DateTimeFormat(undefined, TS[style] || TS.f).format(d);
}

const safeUrl = (u) => /^https?:\/\//i.test(u) ? u : null;

function inline(s, hold) {
  // custom emoji
  s = s.replace(/<(a?):(\w{2,32}):([0-9a-z]{11})>/g, (_, a, name, id) => hold(`<img class="cemoji" src="${emojiUrl(id)}" alt=":${esc(name)}:" title=":${esc(name)}:" draggable="false" loading="lazy">`));
  // timestamps
  s = s.replace(/<t:(-?\d{1,13})(?::([tTdDfFR]))?>/g, (_, n, st) => hold(`<span class="ts" data-ts="${n}" data-st="${st || 'f'}" title="${esc(new Date(n * 1000).toLocaleString())}">${esc(stamp(+n, st || 'f'))}</span>`));
  // user + channel mentions
  s = s.replace(/<@([0-9a-z]{11})>/g, (_, id) => hold(`<span class="ment" data-uid="${id}">@${esc(user(id).display)}</span>`));
  s = s.replace(/<@&([0-9a-z]{11})>/g, (_, id) => {
    let r = null;
    for (const sv of S.servers.values()) { r = (sv.roles || []).find(x => x.id === id); if (r) break; }
    if (!r) return hold('<span class="ment role-ment gone">@deleted-role</span>');
    return hold(`<span class="ment role-ment" style="--rc:${esc(r.color || 'var(--accent)')}">@${esc(r.name)}</span>`);
  });
  s = s.replace(/<#([0-9a-z]{11})>/g, (_, id) => {
    const c = S.channels.get(id);
    return hold(c ? `<span class="ment chan-ment" data-ch="${id}">${c.kind === 'voice' || c.kind === 'stage' ? '🔊' : '#'}${esc(c.name)}</span>` : '<span class="ment chan-ment gone">#unknown</span>');
  });
  s = s.replace(/(^|[^\w<])@(everyone|here)\b/g, (_, pre, w) => pre + hold(`<span class="ment everyone">@${w}</span>`));
  // masked links [text](url)
  s = s.replace(/\[([^\]\n]{1,200})\]\(<?(https?:\/\/[^\s)>]+)>?\)/g, (m, text, u) => {
    const url = safeUrl(u);
    if (!url) return m;
    return hold(`<a href="${esc(url)}" class="masked" target="_blank" rel="noopener noreferrer nofollow" title="${esc(url)}">${esc(text)}</a>`);
  });
  // bare links (<url> suppresses the embed but still links)
  s = s.replace(/<(https?:\/\/[^\s>]+)>/g, (_, u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(u)}</a>`));
  s = s.replace(URL_RE, (u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(u)}</a>`));
  s = esc(s);
  s = s.replace(/\|\|(.+?)\|\|/gs, '<span class="spoiler">$1</span>');
  s = s.replace(/\*\*\*(.+?)\*\*\*/gs, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*(.+?)\*\*/gs, '<strong>$1</strong>');
  s = s.replace(/__(.+?)__/gs, '<u>$1</u>');
  s = s.replace(/~~(.+?)~~/gs, '<s>$1</s>');
  s = s.replace(/(^|[^\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\*)/gs, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_(?!\s)(.+?)(?<!\s)_(?!\w)/gs, '$1<em>$2</em>');
  return s;
}

export function render(body) {
  const ph = [];
  const hold = (html) => `\u0000${ph.push(html) - 1}\u0000`;
  let s = body;
  // code blocks
  s = s.replace(/```(?:([\w+#-]{1,15})\n)?([\s\S]*?)```/g, (_, lang, code) => {
    const c = code.replace(/^\n|\n$/g, '');
    return hold(`<pre${lang ? ` data-lang="${esc(lang.toLowerCase())}"` : ''}><code>${lang ? highlight(c, lang) : esc(c)}</code></pre>`);
  });
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`));
  s = s.replace(/\\([*_~|`\\>#\-\[\]()])/g, (_, c) => hold(esc(c)));

  // block structure, line by line
  const lines = s.split('\n');
  const out = [];
  let list = null; // {type, items: [[depth, html]]}
  let quote = null;
  const flushList = () => {
    if (!list) return;
    let html = '', depth = -1;
    const stack = [];
    for (const [d, t, item] of list.items) {
      while (depth < d) { const tag = t; html += `<${tag}>`; stack.push(tag); depth++; }
      while (depth > d) { html += `</${stack.pop()}>`; depth--; }
      if (stack[depth] !== t) { html += `</${stack.pop()}><${t}>`; stack.push(t); }
      html += `<li>${item}</li>`;
    }
    while (stack.length) html += `</${stack.pop()}>`;
    out.push(hold(html));
    list = null;
  };
  const flushQuote = () => { if (!quote) return; out.push(hold(`<blockquote>${render(quote.join('\n'))}</blockquote>`)); quote = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^>>> ?/.test(line)) { flushList(); quote = [...(quote || []), line.replace(/^>>> ?/, ''), ...lines.slice(i + 1)]; break; }
    const q = /^> ?(.*)$/.exec(line);
    if (q && !/^>\s*$/.test(line + 'x') ) { flushList(); (quote ||= []).push(q[1]); continue; }
    flushQuote();
    const hd = /^(#{1,3}) (.+)$/.exec(line);
    if (hd) { flushList(); out.push(hold(`<h${hd[1].length + 2} class="md-h">${inline(hd[2], hold)}</h${hd[1].length + 2}>`)); continue; }
    const sub = /^-# (.+)$/.exec(line);
    if (sub) { flushList(); out.push(hold(`<small class="md-sub">${inline(sub[1], hold)}</small>`)); continue; }
    const li = /^( *)([-*]|\d{1,3}[.)]) (.+)$/.exec(line);
    if (li) {
      const depth = Math.min(3, Math.floor(li[1].length / 2));
      const t = /\d/.test(li[2]) ? 'ol' : 'ul';
      (list ||= { items: [] }).items.push([depth, t, inline(li[3], hold)]);
      continue;
    }
    flushList();
    out.push(line);
  }
  flushList(); flushQuote();
  // join: block placeholders swallow their own newline
  let html = '';
  for (let i = 0; i < out.length; i++) {
    const seg = out[i];
    const isBlock = /^\u0000\d+\u0000$/.test(seg) && /^<(ul|ol|h\d|small|blockquote|pre)/.test(ph[+seg.slice(1, -1)] || '');
    html += isBlock ? seg : inline(seg, hold);
    if (i < out.length - 1 && !isBlock) html += '\n';
  }
  let prev;
  do { prev = html; html = html.replace(/\u0000(\d+)\u0000/g, (_, i) => ph[+i]); } while (html !== prev && /\u0000\d+\u0000/.test(html));
  return html;
}

export function isJumbo(body) {
  if (!body || body.length > 200 || !EMOJI_ONLY.test(body)) return false;
  const n = (body.match(/<a?:\w+:[0-9a-z]{11}>|\p{Extended_Pictographic}/gu) || []).length;
  return n > 0 && n <= 27 && !/[0-9#*]/.test(body.replace(/<a?:\w+:[0-9a-z]{11}>/g, ''));
}

// Plain-text preview for replies/notifications.
export function plain(body) {
  return body
    .replace(/<a?:(\w+):[0-9a-z]{11}>/g, ':$1:')
    .replace(/<@([0-9a-z]{11})>/g, (_, id) => '@' + user(id).display)
    .replace(/<#([0-9a-z]{11})>/g, (_, id) => '#' + ((S.channels.get(id) || {}).name || 'unknown'))
    .replace(/<t:(-?\d+)(?::([tTdDfFR]))?>/g, (_, n, st) => stamp(+n, st || 'f'))
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1')
    .replace(/^(#{1,3}|-#) /gm, '')
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/\|\|.+?\|\|/gs, '[spoiler]')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Unicode shortcode table (filled by emoji.js once loaded)
export const shortcodes = new Map();

// Convert composer text into wire format: :name: -> emoji, @name -> mention.
export function encode(text, serverCtx) {
  const custom = new Map();
  // current server's emoji win name clashes
  for (const s of S.servers.values()) for (const e of s.emojis) if (!custom.has(e.name) || (serverCtx && s.id === serverCtx)) custom.set(e.name, e);
  // protect code
  const ph = [];
  let s = text.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => `\u0000${ph.push(m) - 1}\u0000`);
  s = s.replace(/(^|[^<\w]):([\w+-]{2,32}):/g, (m, pre, name) => {
    const e = custom.get(name);
    if (e) return `${pre}<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
    const u = shortcodes.get(name.toLowerCase());
    return u ? pre + u : m;
  });
  const srv = serverCtx && S.servers.get(serverCtx);
  if (srv) {
    const byCh = new Map(srv.channels.filter(c => c.kind !== 'thread').map(c => [c.name.toLowerCase(), c]));
    s = s.replace(/(^|[\s(])#([\w-]{1,40})\b/g, (m, pre, name) => { const c = byCh.get(name.toLowerCase()); return c ? `${pre}<#${c.id}>` : m; });
  }
  if (srv && srv.roles) {
    const byRole = new Map(srv.roles.filter(r => r.id !== srv.id).map(r => [r.name.toLowerCase(), r]));
    s = s.replace(/(^|[\s(])@([\w-]{1,40}(?: [\w-]{1,20})?)/g, (m, pre, name) => {
      const r = byRole.get(name.toLowerCase()) || byRole.get(name.split(' ')[0].toLowerCase());
      if (!r) return m;
      if (Object.values(S.users).some(u => u && u.name === name.split(' ')[0].toLowerCase())) return m;
      const rest = byRole.get(name.toLowerCase()) ? '' : name.slice(name.split(' ')[0].length);
      return `${pre}<@&${r.id}>${rest}`;
    });
  }
  const byName = new Map(Object.values(S.users).filter(Boolean).map(u => [u.name, u]));
  s = s.replace(/(^|[\s(])@([a-z0-9_.]{2,24})\b/gi, (m, pre, name) => {
    const u = byName.get(name.toLowerCase());
    return u ? `${pre}<@${u.id}>` : m;
  });
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => ph[+i]);
}

// Back to editable text.
export function decode(body) {
  return body
    .replace(/<a?:(\w+):[0-9a-z]{11}>/g, ':$1:')
    .replace(/<@([0-9a-z]{11})>/g, (_, id) => '@' + user(id).name)
    .replace(/<@&([0-9a-z]{11})>/g, (_, id) => { for (const sv of S.servers.values()) { const r = (sv.roles || []).find(x => x.id === id); if (r) return '@' + r.name; } return '@role'; })
    .replace(/<#([0-9a-z]{11})>/g, (_, id) => '#' + ((S.channels.get(id) || {}).name || 'unknown'));
}
