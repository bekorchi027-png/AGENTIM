import crypto from 'node:crypto';
import { DEFAULT_DOC_SETTINGS, getBotById, listBotsByUser, findBotByTgId, saveBot, deleteBot, clearAllHistory } from '../lib/db.js';
import { encrypt, decrypt, mask, randomToken } from '../lib/crypto.js';
import { json, err, readJson, currentUser, sameOrigin, appUrl } from '../lib/http.js';
import { testKey, PROVIDERS, botApis, resolveApi } from '../lib/ai.js';
import { setupWebhook, removeWebhook, webhookInfo, WEBHOOK_UPDATES } from '../lib/telegram.js';

const MAX_BOTS = 10;
const MAX_APIS = 10;

function publicBot(b) {
  const stats = { messages: b.stats_messages || 0, chats: b.stats_chats || 0, last_at: b.last_at || null };
  return {
    id: b.id,
    name: b.name,
    platform: b.platform,
    tg_username: b.tg_username,
    has_tg_token: Boolean(b.tg_token_enc),
    tg_token_masked: b.tg_token_enc ? mask(decrypt(b.tg_token_enc)) : '',
    provider: b.provider,
    model: b.model,
    base_url: b.base_url,
    api_key_masked: b.api_key_enc ? mask(decrypt(b.api_key_enc)) : '',
    apis: botApis(b).map((a) => ({ id: a.id, name: a.name, provider: a.provider, label: PROVIDERS[a.provider]?.label || a.provider, model: a.model || '', key_masked: mask(decrypt(a.key_enc)) })),
    system_prompt: b.system_prompt || '',
    welcome: b.welcome || '',
    allowed_users: b.allowed_users || '',
    doc_settings: { ...DEFAULT_DOC_SETTINGS, ...(b.doc_settings || {}) },
    image_provider: b.image_provider || 'pollinations',
    image_config: b.image_config || {},
    image_key_masked: b.image_key_enc ? mask(decrypt(b.image_key_enc)) : '',
    active: b.active,
    business: {
      enabled: b.business_enabled !== false,
      away_minutes: Number.isFinite(Number(b.away_minutes)) ? Number(b.away_minutes) : 5,
      connected: Boolean(b.biz_conn?.enabled),
      can_reply: Boolean(b.biz_conn?.can_reply),
      owner: b.biz_conn ? { name: b.biz_conn.name, username: b.biz_conn.username } : null,
    },
    created_at: b.created_at,
    stats,
  };
}

async function ownBot(userId, id) {
  const b = await getBotById(id);
  return b && b.user_id === userId ? b : null;
}

function sanitizeDocSettings(ds) {
  const d = ds && typeof ds === 'object' ? ds : {};
  const out = {};
  if (d.font) out.font = String(d.font).slice(0, 60);
  if (d.font_size) out.font_size = Math.min(72, Math.max(6, Number(d.font_size)));
  if (d.line_spacing) out.line_spacing = Math.min(3, Math.max(0.8, Number(d.line_spacing)));
  if (d.margins_cm) out.margins_cm = Object.fromEntries(['top', 'bottom', 'left', 'right'].map((k) => [k, Math.min(6, Math.max(0.5, Number(d.margins_cm[k]) || 2))]));
  if (['justify', 'left', 'center'].includes(d.align)) out.align = d.align;
  if (d.first_line_indent_cm != null) out.first_line_indent_cm = Math.min(5, Math.max(0, Number(d.first_line_indent_cm) || 0));
  if (d.page_numbers != null) out.page_numbers = Boolean(d.page_numbers);
  if (['bottom-center', 'bottom-right', 'top-right'].includes(d.page_number_position)) out.page_number_position = d.page_number_position;
  if (d.title_page != null) out.title_page = Boolean(d.title_page);
  return out;
}

export async function GET(request) {
  try {
    const user = await currentUser(request);
    if (!user) return err('Kirish talab qilinadi', 401);
    const bots = await listBotsByUser(user.id);
    return json({ ok: true, bots: bots.map((b) => publicBot(b)), providers: PROVIDERS });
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
    const action = body.action || 'save';

    if (action === 'delete') {
      const bot = await ownBot(user.id, body.id);
      if (!bot) return err('Bot topilmadi', 404);
      if (bot.tg_token_enc) await removeWebhook(decrypt(bot.tg_token_enc)).catch(() => {});
      await deleteBot(bot.id);
      return json({ ok: true });
    }
    if (action === 'status') {
      const bot = await ownBot(user.id, body.id);
      if (!bot) return err('Bot topilmadi', 404);
      if (!bot.tg_token_enc) return json({ ok: true, status: 'no_token' });
      const token = decrypt(bot.tg_token_enc);
      let info = await webhookInfo(token);
      let r = info.result || {};
      // Eski ulanishlarda Telegram Business xabarlari yoqilmagan: webhook'ni yangilab qo'yamiz
      if (r.url && bot.active && WEBHOOK_UPDATES.some((u) => !(r.allowed_updates || ['message']).includes(u))) {
        await setupWebhook(token, r.url, bot.webhook_secret).catch(() => {});
        info = await webhookInfo(token);
        r = info.result || {};
      }
      return json({ ok: true, status: r.url ? 'connected' : 'not_connected', pending: r.pending_update_count || 0, last_error: r.last_error_message || null, last_error_at: r.last_error_date ? new Date(r.last_error_date * 1000).toISOString() : null });
    }
    if (action === 'business_reset') {
      const bot = await ownBot(user.id, body.id);
      if (!bot) return err('Bot topilmadi', 404);
      await saveBot({ id: bot.id, biz_owner_id: null, biz_conn: null }, false);
      return json({ ok: true, bot: publicBot(await getBotById(bot.id)) });
    }
    if (action === 'clear_memory') {
      const bot = await ownBot(user.id, body.id);
      if (!bot) return err('Bot topilmadi', 404);
      await clearAllHistory(bot.id);
      return json({ ok: true });
    }
    if (action !== 'save') return err('Noma\'lum amal');

    // ---- Saqlash ----
    const existing = body.id ? await ownBot(user.id, body.id) : null;
    if (body.id && !existing) return err('Bot topilmadi', 404);
    if (!existing) {
      const n = (await listBotsByUser(user.id)).length;
      if (n >= MAX_BOTS) return err(`Bitta akkauntda ${MAX_BOTS} tagacha bot bo'lishi mumkin`);
    }
    const id = existing?.id || crypto.randomUUID();
    const name = String(body.name || existing?.name || 'Mening agentim').trim().slice(0, 60);
    let provider, model, baseUrl, apiKeyEnc, apis = null, keyInfo = null;
    if (Array.isArray(body.apis)) {
      // ---- Yangi usul: foydalanuvchi API nomini o'zi yozadi, xohlagancha qo'shadi ----
      if (body.apis.length > MAX_APIS) return err(`Bitta agentga ${MAX_APIS} tagacha API qo'shish mumkin`);
      const prev = existing ? botApis(existing) : [];
      apis = [];
      for (const [i, a] of body.apis.entries()) {
        const apiName = String(a?.name || '').trim().slice(0, 120);
        const keyNew = String(a?.key || '').trim();
        const old = a?.id ? prev.find((x) => x.id === a.id) : null;
        if (!apiName && !keyNew) continue;
        if (!apiName) return err(`${i + 1}-qator: API nomini yozing (masalan: Gemini)`);
        if (!keyNew && !old) return err(`"${apiName}": kalitni kiriting`);
        if (!keyNew) { apis.push({ ...old, name: apiName }); continue; }
        if (apis.some((x) => decrypt(x.key_enc) === keyNew)) return err(`"${apiName}": bu kalit ro'yxatda allaqachon bor`);
        const r = await resolveApi({ name: apiName, apiKey: keyNew });
        if (!r.ok) return err(`"${apiName}": ${r.error || 'kalit ishlamadi'}`);
        apis.push({ id: old?.id || crypto.randomUUID().slice(0, 8), name: apiName, provider: r.provider, model: r.model || '', base_url: r.baseUrl || null, key_enc: encrypt(keyNew) });
        keyInfo = r;
      }
      if (!apis.length) return err('Kamida bitta AI API qo\'shing');
      ({ provider, model } = apis[0]);
      baseUrl = apis[0].base_url;
      apiKeyEnc = apis[0].key_enc;
    } else {
      provider = PROVIDERS[body.provider] ? body.provider : (existing?.provider || 'gemini');
      const apiKeyNew = String(body.api_key || '').trim();
      const apiKey = apiKeyNew || (existing?.api_key_enc ? decrypt(existing.api_key_enc) : '');
      if (!apiKey) return err('AI kaliti (API key) kerak');
      baseUrl = provider === 'custom' ? String(body.base_url || '').trim() : null;
      if (provider === 'custom' && !/^https:\/\//.test(baseUrl || '')) return err('Base URL https:// bilan boshlanishi kerak');
      model = String(body.model || '').trim() || existing?.model || PROVIDERS[provider].defaultModel;
      if (existing && existing.provider !== provider && !body.model) model = PROVIDERS[provider].defaultModel;

      const mustTest = apiKeyNew || !existing || existing.provider !== provider || existing.model !== model || existing.base_url !== baseUrl;
      if (mustTest) {
        keyInfo = await testKey({ provider, apiKey, model, baseUrl });
        if (!keyInfo.ok) return err(keyInfo.error || 'AI kaliti ishlamadi');
        model = keyInfo.model || model;
      }
      apiKeyEnc = encrypt(apiKey);
    }

    const imageProvider = ['pollinations', 'cloudflare', 'gemini'].includes(body.image_provider) ? body.image_provider : (existing?.image_provider || 'pollinations');
    const imageKeyNew = String(body.image_key || '').trim();
    const imageConfig = { account_id: String(body.image_config?.account_id || existing?.image_config?.account_id || '').trim().slice(0, 64), model: String(body.image_config?.model || '').trim().slice(0, 80) };
    const docSettings = body.doc_settings ? sanitizeDocSettings(body.doc_settings) : (existing?.doc_settings || {});
    const active = body.active == null ? (existing ? existing.active : true) : Boolean(body.active);
    const allowed = String(body.allowed_users ?? existing?.allowed_users ?? '').slice(0, 2000);

    let tgUsername = existing?.tg_username || null;
    const tgTokenNew = String(body.tg_token || '').trim();
    if (tgTokenNew && !/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(tgTokenNew)) return err('Telegram token ko\'rinishi noto\'g\'ri. U "123456789:AA..." ko\'rinishida bo\'ladi.');
    const tgToken = tgTokenNew || (existing?.tg_token_enc ? decrypt(existing.tg_token_enc) : '');
    if (tgTokenNew) {
      const dup = (await findBotByTgId(tgTokenNew.split(':')[0])).filter((b) => b.id !== id);
      if (dup.length) return err('Bu Telegram bot allaqachon boshqa agentga ulangan');
    }
    const secret = existing?.webhook_secret || randomToken(24);

    let tgResult = null;
    if (tgToken && active && (tgTokenNew || !existing?.active || body.reconnect)) {
      tgResult = await setupWebhook(tgToken, `${appUrl(request)}/api/telegram?id=${id}`, secret);
      if (!tgResult.ok) return err(tgResult.error);
      tgUsername = tgResult.username;
    } else if (tgToken && !active && existing?.active) {
      await removeWebhook(tgToken).catch(() => {});
    }

    const values = {
      id,
      user_id: user.id,
      name,
      platform: 'telegram',
      tg_token_enc: tgToken ? encrypt(tgToken) : null,
      tg_bot_id: tgToken ? tgToken.split(':')[0] : null,
      tg_username: tgUsername,
      webhook_secret: secret,
      provider,
      model,
      base_url: baseUrl,
      api_key_enc: apiKeyEnc,
      ...(apis ? { apis } : {}),
      system_prompt: String(body.system_prompt ?? existing?.system_prompt ?? '').slice(0, 8000),
      welcome: String(body.welcome ?? existing?.welcome ?? '').slice(0, 3000),
      allowed_users: allowed,
      doc_settings: docSettings,
      image_provider: imageProvider,
      image_key_enc: imageKeyNew ? encrypt(imageKeyNew) : (body.clear_image_key ? null : existing?.image_key_enc || null),
      image_config: imageConfig,
      active,
      business_enabled: body.business_enabled == null ? (existing ? existing.business_enabled !== false : true) : Boolean(body.business_enabled),
      away_minutes: body.away_minutes == null ? (existing?.away_minutes ?? 5) : Math.min(Math.max(Math.round(Number(body.away_minutes) || 0), 0), 1440),
    };
    const saved = await saveBot(values, !existing);
    return json({ ok: true, bot: publicBot(saved), models: keyInfo?.models || null, telegram: tgResult });
  } catch (e) {
    console.error(e);
    return err(`Server xatosi: ${e.message}`, 500);
  }
}
