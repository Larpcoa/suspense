// Message formatting: a small, safe subset of markdown.
// Everything is HTML-escaped first; rich bits are swapped in via placeholders.
import { esc } from './util.js';
import { emojiUrl } from './api.js';
import { user, S } from './state.js';

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}]/g;
const EMOJI_ONLY = /^(?:\s|\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f|<a?:\w+:[0-9a-z]{11}>)+$/u;

export function render(body) {
  const ph = [];
  const hold = (html) => `\u0000${ph.push(html) - 1}\u0000`;
  let s = body;

  // code blocks
  s = s.replace(/```(?:([\w+-]{1,15})\n)?([\s\S]*?)```/g, (_, lang, code) => hold(`<pre><code>${esc(code.replace(/^\n|\n$/g, ''))}</code></pre>`));
  // inline code
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`));
  // backslash escapes: \* \_ \~ \| \` \\ \> render literally
  s = s.replace(/\\([*_~|`\\>])/g, (_, c) => hold(esc(c)));
  // custom emoji
  s = s.replace(/<(a?):(\w{2,32}):([0-9a-z]{11})>/g, (_, a, name, id) => hold(`<img class="cemoji" src="${emojiUrl(id)}" alt=":${esc(name)}:" title=":${esc(name)}:" draggable="false" loading="lazy">`));
  // mentions
  s = s.replace(/<@([0-9a-z]{11})>/g, (_, id) => hold(`<span class="ment" data-uid="${id}">@${esc(user(id).display)}</span>`));
  // links
  s = s.replace(URL_RE, (u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(u)}</a>`));

  s = esc(s);
  // block quotes (escaped ">" is &gt;)
  s = s.replace(/(^|\n)&gt; ?([^\n]*)/g, (_, pre, line) => `${pre}\u0001${line}\u0002`);
  s = s.replace(/(?:\u0001[^\u0002]*\u0002\n?)+/g, (blk) => `<blockquote>${blk.replace(/\u0001([^\u0002]*)\u0002\n?/g, '$1\n').replace(/\n$/, '')}</blockquote>`);
  // inline styles
  s = s.replace(/\|\|(.+?)\|\|/gs, '<span class="spoiler">$1</span>');
  s = s.replace(/\*\*(.+?)\*\*/gs, '<strong>$1</strong>');
  s = s.replace(/__(.+?)__/gs, '<u>$1</u>');
  s = s.replace(/~~(.+?)~~/gs, '<s>$1</s>');
  s = s.replace(/(^|[^\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\*)/gs, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_(?!\s)(.+?)(?<!\s)_(?!\w)/gs, '$1<em>$2</em>');

  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => ph[+i]);
  return s;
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
    .replace(/<@([0-9a-z]{11})>/g, (_, id) => '@' + user(id).name);
}
