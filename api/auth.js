import { findUserByEmail, createUser, updateUser } from '../lib/db.js';
import { hashPassword, verifyPassword, signSession } from '../lib/crypto.js';
import { json, err, readJson, currentUser, sessionCookie, clearCookie, sameOrigin } from '../lib/http.js';

export async function GET(request) {
  try {
    const user = await currentUser(request);
    return json({ ok: true, user });
  } catch (e) {
    console.error(e);
    return err('Server xatosi', 500);
  }
}

export async function POST(request) {
  if (!sameOrigin(request)) return err('Ruxsat yo\'q', 403);
  try {
    const body = await readJson(request);
    const action = body.action;
    if (action === 'logout') return json({ ok: true }, 200, { 'set-cookie': clearCookie });

    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err('Email manzil noto\'g\'ri');
    if (password.length < 8) return err('Parol kamida 8 ta belgidan iborat bo\'lsin');

    if (action === 'register') {
      const name = String(body.name || '').trim().slice(0, 80) || email.split('@')[0];
      const u = await createUser({ email, pass_hash: hashPassword(password), name });
      if (!u) return err('Bu email bilan ro\'yxatdan o\'tilgan. Kirish bo\'limidan foydalaning.');
      return json({ ok: true, user: u }, 200, { 'set-cookie': sessionCookie(signSession(u.id)) });
    }
    if (action === 'login') {
      const u = await findUserByEmail(email);
      if (u?.locked_until && new Date(u.locked_until) > new Date()) return err('Ko\'p noto\'g\'ri urinish. 10 daqiqadan so\'ng qayta urinib ko\'ring.', 429);
      if (!u || !verifyPassword(password, u.pass_hash)) {
        if (u) {
          const fails = (u.failed_logins || 0) + 1;
          await updateUser(u.id, { failed_logins: fails >= 8 ? 0 : fails, locked_until: fails >= 8 ? new Date(Date.now() + 10 * 60_000) : null });
        }
        return err('Email yoki parol noto\'g\'ri', 401);
      }
      await updateUser(u.id, { failed_logins: 0, locked_until: null, last_login: new Date() });
      return json({ ok: true, user: { id: u.id, email: u.email, name: u.name, role: u.role } }, 200, { 'set-cookie': sessionCookie(signSession(u.id)) });
    }
    return err('Noma\'lum amal');
  } catch (e) {
    console.error(e);
    return err('Server xatosi', 500);
  }
}
