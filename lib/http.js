import { verifySession } from './crypto.js';
import { getUser } from './db.js';

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

export function err(message, status = 400) {
  return json({ ok: false, error: message }, status);
}

export async function readJson(request, maxBytes = 4_400_000) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > maxBytes) throw new Error('So\'rov juda katta');
  try { return await request.json(); } catch { return {}; }
}

export function getCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function sessionCookie(token, maxAgeDays = 30) {
  return `sid=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeDays * 86400}`;
}

export const clearCookie = 'sid=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';

export async function currentUser(request) {
  const uid = verifySession(getCookie(request, 'sid'));
  if (!uid) return null;
  const u = await getUser(uid);
  return u ? { id: u.id, email: u.email, name: u.name, role: u.role } : null;
}

// CSRF himoyasi: o'zgartiruvchi so'rovlar faqat o'z saytimizdan kelsin
export function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === request.headers.get('host'); } catch { return false; }
}

export function appUrl(request) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.RENDER_EXTERNAL_URL) return process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '');
  return `https://${request.headers.get('host')}`;
}
