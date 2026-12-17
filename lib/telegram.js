// Telegram Bot API yordamchilari
const API = 'https://api.telegram.org';

export async function tg(token, method, body, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const isForm = body instanceof FormData;
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: isForm ? undefined : { 'content-type': 'application/json' },
      body: isForm ? body : JSON.stringify(body || {}),
      signal: ctrl.signal,
    });
    const j = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    return j;
  } finally {
    clearTimeout(t);
  }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Oddiy Markdown -> Telegram HTML
export function mdToTgHtml(md) {
  const blocks = [];
  let s = String(md || '').replace(/```(?:[\w-]+)?\n?([\s\S]*?)```/g, (_, code) => {
    blocks.push(`<pre>${escapeHtml(code.trimEnd())}</pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  s = escapeHtml(s);
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>');
  s = s.replace(/^\s*[-*]\s+/gm, '• ');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, txt, url) => `<a href="${url.replace(/"/g, '&quot;')}">${txt}</a>`);
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[Number(i)]);
  return s;
}

function splitText(text, max = 3800) {
  const parts = [];
  let rest = String(text || '');
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

export async function sendText(token, chatId, text, extra = {}) {
  for (const part of splitText(text)) {
    const r = await tg(token, 'sendMessage', { chat_id: chatId, text: mdToTgHtml(part), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
    if (!r.ok) await tg(token, 'sendMessage', { chat_id: chatId, text: part, ...extra });
  }
}

function appendExtra(fd, extra) {
  for (const [k, v] of Object.entries(extra || {})) if (v != null) fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
}

export async function sendFile(token, chatId, file, caption, extra = {}) {
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  appendExtra(fd, extra);
  if (caption) fd.append('caption', caption.slice(0, 1000));
  fd.append('document', new Blob([file.data], { type: file.mime }), file.name);
  return tg(token, 'sendDocument', fd, 120000);
}

export async function sendPhoto(token, chatId, img, caption, extra = {}) {
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  appendExtra(fd, extra);
  if (caption) fd.append('caption', caption.slice(0, 1000));
  const ext = (img.mime || 'image/jpeg').split('/')[1] || 'jpg';
  fd.append('photo', new Blob([img.data], { type: img.mime || 'image/jpeg' }), `rasm.${ext}`);
  const r = await tg(token, 'sendPhoto', fd, 120000);
  if (!r.ok) return sendFile(token, chatId, { data: img.data, mime: img.mime || 'image/jpeg', name: `rasm.${ext}` }, caption, extra);
  return r;
}

export async function downloadFile(token, fileId) {
  const r = await tg(token, 'getFile', { file_id: fileId });
  if (!r.ok) throw new Error(r.description || 'getFile xatosi');
  const res = await fetch(`${API}/file/bot${token}/${r.result.file_path}`);
  if (!res.ok) throw new Error(`Fayl yuklab olinmadi: ${res.status}`);
  return { data: Buffer.from(await res.arrayBuffer()), path: r.result.file_path };
}

// Telegram Business: bot egasining shaxsiy chatlarida ham ishlashi uchun
export const WEBHOOK_UPDATES = ['message', 'business_connection', 'business_message'];

export async function setupWebhook(token, url, secret) {
  const me = await tg(token, 'getMe', {});
  if (!me.ok) return { ok: false, error: 'Bot token noto\'g\'ri. BotFather bergan tokenni to\'liq nusxalang.' };
  const wh = await tg(token, 'setWebhook', { url, secret_token: secret, allowed_updates: WEBHOOK_UPDATES, drop_pending_updates: true, max_connections: 20 });
  if (!wh.ok) return { ok: false, error: `Webhook o'rnatilmadi: ${wh.description}` };
  await tg(token, 'setMyCommands', {
    commands: [
      { command: 'start', description: 'Boshlash va imkoniyatlar' },
      { command: 'yangi', description: 'Yangi suhbat (xotirani tozalash)' },
      { command: 'sozlamalar', description: 'Hujjat formatlash sozlamalari' },
      { command: 'yordam', description: 'Yordam' },
    ],
  });
  return { ok: true, username: me.result.username, name: me.result.first_name, id: me.result.id };
}

export async function removeWebhook(token) {
  return tg(token, 'deleteWebhook', { drop_pending_updates: false });
}

export async function webhookInfo(token) {
  return tg(token, 'getWebhookInfo', {});
}
