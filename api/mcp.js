import { getBotById, listMcp, getMcp, saveMcp, deleteMcp } from '../lib/db.js';
import { encrypt, decrypt, mask } from '../lib/crypto.js';
import { json, err, readJson, currentUser, sameOrigin } from '../lib/http.js';
import { validateMcpUrl, probeMcp } from '../lib/mcp.js';

async function ownBot(userId, id) {
  const b = await getBotById(id);
  return b && b.user_id === userId ? b : null;
}

function pub(s) {
  return { id: s.id, bot_id: s.bot_id, name: s.name, url: s.url, auth_header: s.auth_header, auth_masked: s.auth_value_enc ? mask(decrypt(s.auth_value_enc)) : '', enabled: s.enabled, tools_count: s.tools_count };
}

export async function GET(request) {
  try {
    const user = await currentUser(request);
    if (!user) return err('Kirish talab qilinadi', 401);
    const botId = new URL(request.url).searchParams.get('bot');
    if (!(await ownBot(user.id, botId))) return err('Bot topilmadi', 404);
    const rows = await listMcp(botId);
    return json({ ok: true, servers: rows.map(pub) });
  } catch (e) {
    console.error(e);
    return err('Server xatosi', 500);
  }
}

export async function POST(request) {
  if (!sameOrigin(request)) return err('Ruxsat yo\'q', 403);
  try {
    const user = await currentUser(request);
    if (!user) return err('Kirish talab qilinadi', 401);
    const body = await readJson(request);
    if (!(await ownBot(user.id, body.bot_id))) return err('Bot topilmadi', 404);
    const action = body.action || 'save';

    if (action === 'delete') {
      await deleteMcp(body.bot_id, body.id);
      return json({ ok: true });
    }
    if (action === 'toggle') {
      if (await getMcp(body.bot_id, body.id)) await saveMcp(body.bot_id, body.id, { enabled: Boolean(body.enabled) });
      return json({ ok: true });
    }
    if (action === 'save') {
      const url = String(body.url || '').trim();
      const bad = validateMcpUrl(url);
      if (bad) return err(bad);
      const name = String(body.name || new URL(url).hostname).trim().slice(0, 40);
      const authHeader = String(body.auth_header || 'Authorization').trim().slice(0, 60) || 'Authorization';
      if (!/^[A-Za-z0-9-]+$/.test(authHeader)) return err('Sarlavha nomi faqat harf, raqam va "-" dan iborat bo\'lsin');
      const existing = body.id ? await getMcp(body.bot_id, body.id) : null;
      const authValue = String(body.auth_value || '').trim();
      const authEnc = authValue ? encrypt(authValue) : existing?.auth_value_enc || null;
      const n = (await listMcp(body.bot_id)).length;
      if (!existing && n >= 8) return err('Bitta botga 8 tagacha xizmat ulash mumkin');

      const probe = await probeMcp({ name, url, auth_header: authHeader, auth_value_enc: authEnc });
      if (!probe.ok) return err(`Ulanib bo'lmadi: ${probe.error}`);
      const row = await saveMcp(body.bot_id, existing?.id, { bot_id: body.bot_id, name, url, auth_header: authHeader, auth_value_enc: authEnc, tools_count: probe.tools.length, enabled: true });
      return json({ ok: true, server: pub(row), tools: probe.tools });
    }
    return err('Noma\'lum amal');
  } catch (e) {
    console.error(e);
    return err(`Server xatosi: ${e.message}`, 500);
  }
}
