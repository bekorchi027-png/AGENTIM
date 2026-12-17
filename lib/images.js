// Rasm yaratish: Pollinations (kalitsiz, bepul), Cloudflare Workers AI (bepul limit), Gemini
import { decrypt } from './crypto.js';
import { botApis } from './ai.js';

async function fetchBuffer(url, opts = {}, ms = 60000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: res.ok, status: res.status, buf, type: res.headers.get('content-type') || '' };
  } finally {
    clearTimeout(t);
  }
}

function sniff(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf.slice(0, 4).toString() === 'RIFF') return 'webp';
  return null;
}

async function pollinations(prompt, { width, height, key }) {
  const seed = Math.floor(Math.random() * 1e9);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 900))}?width=${width}&height=${height}&nologo=true&seed=${seed}&model=flux`;
  const headers = key ? { authorization: `Bearer ${key}` } : {};
  const r = await fetchBuffer(url, { headers }, 70000);
  if (r.status === 402 || r.status === 429) throw new Error('Pollinations bepul limiti: bir necha soniyadan keyin qayta urinib ko\'ring yoki saytda o\'z kalitingizni qo\'shing');
  if (!r.ok) throw new Error(`Pollinations xatosi ${r.status}`);
  const type = sniff(r.buf);
  if (!type) throw new Error('Pollinations rasm qaytarmadi');
  return { data: r.buf, type };
}

async function cloudflare(prompt, { accountId, token }) {
  if (!accountId || !token) throw new Error('Cloudflare Account ID va token kerak');
  const r = await fetchBuffer(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/black-forest-labs/flux-1-schnell`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: prompt.slice(0, 2000), steps: 6 }),
  }, 60000);
  if (!r.ok) throw new Error(`Cloudflare xatosi ${r.status}`);
  const j = JSON.parse(r.buf.toString('utf8'));
  const b64 = j?.result?.image;
  if (!b64) throw new Error('Cloudflare rasm qaytarmadi');
  const buf = Buffer.from(b64, 'base64');
  return { data: buf, type: sniff(buf) || 'jpg' };
}

async function gemini(prompt, { apiKey, model }) {
  const m = model || 'gemini-2.5-flash-image';
  const r = await fetchBuffer(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE', 'TEXT'] } }),
  }, 90000);
  if (!r.ok) throw new Error(r.status === 429 ? 'Gemini rasm limiti tugagan (bepul tarifda rasm yaratish cheklangan)' : `Gemini rasm xatosi ${r.status}`);
  const j = JSON.parse(r.buf.toString('utf8'));
  const part = (j.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData);
  if (!part) throw new Error('Gemini rasm qaytarmadi');
  const buf = Buffer.from(part.inlineData.data, 'base64');
  return { data: buf, type: sniff(buf) || 'png' };
}

export async function generateImage(bot, prompt, { width = 1024, height = 1024 } = {}) {
  const provider = bot.image_provider || 'pollinations';
  const cfg = bot.image_config || {};
  const key = bot.image_key_enc ? decrypt(bot.image_key_enc) : '';
  width = Math.min(Math.max(Number(width) || 1024, 256), 1536);
  height = Math.min(Math.max(Number(height) || 1024, 256), 1536);
  if (provider === 'cloudflare') return cloudflare(prompt, { accountId: cfg.account_id, token: key });
  if (provider === 'gemini') {
    const g = botApis(bot).find((a) => a.provider === 'gemini');
    const apiKey = key || (g ? decrypt(g.key_enc) : '');
    return gemini(prompt, { apiKey, model: cfg.model });
  }
  return pollinations(prompt, { width, height, key });
}
