// Ma'lumotlar bazasi: PostgreSQL (Neon bepul tarifi yoki istalgan Postgres)
// Ulanish manzili faqat DATABASE_URL muhit o'zgaruvchisidan olinadi, kodda saqlanmaydi.
// Jadvallar birinchi so'rovda avtomatik yaratiladi.
import crypto from 'node:crypto';
import postgres from 'postgres';

let _sql;
let _ready;

function dbUrl() {
  return (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
}

export function dbConfigured() {
  return Boolean(dbUrl());
}

export function db() {
  if (!_sql) {
    let url = dbUrl();
    if (!url) throw new Error('DATABASE_URL sozlanmagan');
    // Neon manzilidagi channel_binding/sslmode parametrlari kutubxonaga kerak emas: SSL quyida yoqiladi
    try {
      const u = new URL(url);
      for (const k of ['channel_binding', 'sslmode', 'sslrootcert']) u.searchParams.delete(k);
      url = u.toString();
    } catch { /* noto'g'ri manzil bo'lsa, ulanishda xato chiqadi */ }
    const local = /@(localhost|127\.0\.0\.1)(:|\/)/.test(url);
    _sql = postgres(url, {
      ssl: local ? false : 'require',
      max: Number(process.env.DB_POOL_MAX) || 5,
      idle_timeout: 20,
      connect_timeout: 30,
      prepare: false,
      onnotice: () => {},
    });
  }
  return _sql;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bots (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tg_bot_id text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  stats_messages integer NOT NULL DEFAULT 0,
  stats_chats integer NOT NULL DEFAULT 0,
  last_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bots_user_idx ON bots(user_id);
CREATE INDEX IF NOT EXISTS bots_tg_idx ON bots(tg_bot_id);
CREATE TABLE IF NOT EXISTS mcp_servers (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_bot_idx ON mcp_servers(bot_id);
CREATE TABLE IF NOT EXISTS chats (
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  chat_id text NOT NULL,
  prefs jsonb NOT NULL DEFAULT '{}'::jsonb,
  user_messages integer NOT NULL DEFAULT 0,
  rate_start bigint NOT NULL DEFAULT 0,
  rate_count integer NOT NULL DEFAULT 0,
  last_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, chat_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id bigserial PRIMARY KEY,
  bot_id uuid NOT NULL,
  chat_id text NOT NULL,
  role text NOT NULL,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (bot_id, chat_id) REFERENCES chats(bot_id, chat_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS messages_chat_idx ON messages(bot_id, chat_id, id DESC);
CREATE TABLE IF NOT EXISTS tg_updates (
  bot_id uuid NOT NULL,
  update_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, update_id)
);
CREATE INDEX IF NOT EXISTS tg_updates_created_idx ON tg_updates(created_at);
`;

async function q() {
  const sql = db();
  if (!_ready) {
    _ready = sql.unsafe(SCHEMA).then(() => true).catch((e) => { _ready = null; throw e; });
  }
  await _ready;
  return sql;
}

export const DEFAULT_DOC_SETTINGS = {
  font: 'Times New Roman',
  font_size: 14,
  line_spacing: 1.5,
  margins_cm: { top: 2, bottom: 2, left: 3, right: 1.5 },
  align: 'justify',
  first_line_indent_cm: 1.25,
  page_numbers: true,
  page_number_position: 'bottom-center',
  title_page: false,
};

const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
const json = (v) => JSON.parse(JSON.stringify(v ?? {})); // Date -> ISO satr, undefined -> olib tashlanadi
const chatKey = (chatId) => String(chatId).replace(/\//g, '_');

function strip(obj, keys) {
  const o = { ...obj };
  for (const k of keys) delete o[k];
  return o;
}

function userRow(r) {
  if (!r) return null;
  return { ...r.data, id: r.id, email: r.email, created_at: r.created_at };
}

function botRow(r) {
  if (!r) return null;
  return {
    ...r.data,
    id: r.id,
    user_id: r.user_id,
    tg_bot_id: r.tg_bot_id,
    stats_messages: r.stats_messages,
    stats_chats: r.stats_chats,
    last_at: r.last_at,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function mcpRow(r) {
  if (!r) return null;
  return { ...r.data, id: r.id, bot_id: r.bot_id, created_at: r.created_at };
}

// ---------- Foydalanuvchilar ----------
export async function getUser(id) {
  if (!isUuid(id)) return null;
  const sql = await q();
  const [r] = await sql`SELECT * FROM users WHERE id = ${id}`;
  return userRow(r);
}

export async function findUserByEmail(email) {
  const sql = await q();
  const [r] = await sql`SELECT * FROM users WHERE email = ${email}`;
  return userRow(r);
}

export async function createUser({ email, pass_hash, name }) {
  const sql = await q();
  const id = crypto.randomUUID();
  const now = new Date();
  const data = json({ pass_hash, name, role: 'user', failed_logins: 0, locked_until: null, last_login: now });
  const rows = await sql`
    INSERT INTO users (id, email, data) VALUES (${id}, ${email}, ${sql.json(data)})
    ON CONFLICT (email) DO NOTHING RETURNING id`;
  if (!rows.length) return null;
  return { id, email, name, role: 'user' };
}

export async function updateUser(id, patch) {
  const sql = await q();
  const p = json(strip(patch, ['id', 'email', 'created_at']));
  await sql`UPDATE users SET data = data || ${sql.json(p)} WHERE id = ${id}`;
}

// ---------- Botlar ----------
const BOT_COLS = ['id', 'user_id', 'tg_bot_id', 'stats_messages', 'stats_chats', 'last_at', 'created_at', 'updated_at'];

export async function getBotById(id) {
  if (!isUuid(id)) return null;
  const sql = await q();
  const [r] = await sql`SELECT * FROM bots WHERE id = ${id}`;
  return botRow(r);
}

export async function listBotsByUser(userId) {
  if (!isUuid(userId)) return [];
  const sql = await q();
  const rows = await sql`SELECT * FROM bots WHERE user_id = ${userId} ORDER BY created_at`;
  return rows.map(botRow);
}

export async function findBotByTgId(tgBotId) {
  const sql = await q();
  const rows = await sql`SELECT * FROM bots WHERE tg_bot_id = ${String(tgBotId)} LIMIT 5`;
  return rows.map(botRow);
}

export async function saveBot(values, isNew) {
  const sql = await q();
  const data = json(strip(values, BOT_COLS));
  const tg = values.tg_bot_id != null ? String(values.tg_bot_id) : null;
  if (isNew) {
    await sql`
      INSERT INTO bots (id, user_id, tg_bot_id, data)
      VALUES (${values.id}, ${values.user_id}, ${tg}, ${sql.json(data)})`;
  } else if ('tg_bot_id' in values) {
    await sql`UPDATE bots SET data = data || ${sql.json(data)}, tg_bot_id = ${tg}, updated_at = now() WHERE id = ${values.id}`;
  } else {
    await sql`UPDATE bots SET data = data || ${sql.json(data)}, updated_at = now() WHERE id = ${values.id}`;
  }
  return getBotById(values.id);
}

export async function deleteBot(id) {
  if (!isUuid(id)) return;
  const sql = await q();
  await sql`DELETE FROM bots WHERE id = ${id}`;
  await sql`DELETE FROM tg_updates WHERE bot_id = ${id}`;
}

export async function countBots() {
  const sql = await q();
  const [r] = await sql`SELECT count(*)::int AS n FROM bots`;
  return r.n;
}

// ---------- MCP xizmatlar ----------
export async function listMcp(botId) {
  if (!isUuid(botId)) return [];
  const sql = await q();
  const rows = await sql`SELECT * FROM mcp_servers WHERE bot_id = ${botId} ORDER BY created_at`;
  return rows.map(mcpRow);
}

export async function getMcpServers(botId) {
  return (await listMcp(botId)).filter((s) => s.enabled);
}

export async function getMcp(botId, id) {
  if (!isUuid(id) || !isUuid(botId)) return null;
  const sql = await q();
  const [r] = await sql`SELECT * FROM mcp_servers WHERE id = ${id} AND bot_id = ${botId}`;
  return mcpRow(r);
}

export async function saveMcp(botId, id, values) {
  const sql = await q();
  const data = json(strip(values, ['id', 'bot_id', 'created_at']));
  if (id) {
    await sql`UPDATE mcp_servers SET data = data || ${sql.json(data)} WHERE id = ${id} AND bot_id = ${botId}`;
  } else {
    id = crypto.randomUUID();
    await sql`INSERT INTO mcp_servers (id, bot_id, data) VALUES (${id}, ${botId}, ${sql.json(data)})`;
  }
  return getMcp(botId, id);
}

export async function deleteMcp(botId, id) {
  if (!isUuid(id) || !isUuid(botId)) return;
  const sql = await q();
  await sql`DELETE FROM mcp_servers WHERE id = ${id} AND bot_id = ${botId}`;
}

// ---------- Suhbat xotirasi ----------
async function ensureChat(sql, botId, chatId) {
  await sql`INSERT INTO chats (bot_id, chat_id) VALUES (${botId}, ${chatId}) ON CONFLICT DO NOTHING`;
}

export async function loadHistory(botId, chatId, limit = 16) {
  const sql = await q();
  const rows = await sql`
    SELECT role, content FROM messages
    WHERE bot_id = ${botId} AND chat_id = ${chatKey(chatId)}
    ORDER BY id DESC LIMIT ${limit}`;
  return rows.reverse().map((r) => ({ role: r.role, content: r.content }));
}

export async function saveMessage(botId, chatId, role, content) {
  if (!content) return;
  const sql = await q();
  const cid = chatKey(chatId);
  await ensureChat(sql, botId, cid);
  await sql`INSERT INTO messages (bot_id, chat_id, role, content) VALUES (${botId}, ${cid}, ${role}, ${String(content).slice(0, 20000)})`;
  if (role === 'user') {
    const [c] = await sql`
      UPDATE chats SET user_messages = user_messages + 1, last_at = now()
      WHERE bot_id = ${botId} AND chat_id = ${cid}
      RETURNING user_messages`;
    const firstTime = c && c.user_messages === 1;
    await sql`
      UPDATE bots SET stats_messages = stats_messages + 1, last_at = now(),
        stats_chats = stats_chats + ${firstTime ? 1 : 0}
      WHERE id = ${botId}`;
  }
}

export async function clearHistory(botId, chatId) {
  const sql = await q();
  await sql`DELETE FROM messages WHERE bot_id = ${botId} AND chat_id = ${chatKey(chatId)}`;
}

export async function clearAllHistory(botId) {
  const sql = await q();
  await sql`DELETE FROM chats WHERE bot_id = ${botId}`;
  await sql`UPDATE bots SET stats_messages = 0, stats_chats = 0 WHERE id = ${botId}`;
}

export async function getChatPrefs(botId, chatId) {
  const sql = await q();
  const [r] = await sql`SELECT prefs FROM chats WHERE bot_id = ${botId} AND chat_id = ${chatKey(chatId)}`;
  return (r && r.prefs) || {};
}

export async function saveChatPrefs(botId, chatId, prefs) {
  const sql = await q();
  const cid = chatKey(chatId);
  await sql`
    INSERT INTO chats (bot_id, chat_id, prefs) VALUES (${botId}, ${cid}, ${sql.json(json(prefs))})
    ON CONFLICT (bot_id, chat_id) DO UPDATE SET prefs = EXCLUDED.prefs, updated_at = now()`;
}

// Bir chatdan soatiga `limit` tagacha so'rov. true = ruxsat, false = chegara.
export async function takeRateSlot(botId, chatId, limit = 60) {
  const sql = await q();
  const cid = chatKey(chatId);
  const now = Date.now();
  await ensureChat(sql, botId, cid);
  const [r] = await sql`
    UPDATE chats SET
      rate_start = CASE WHEN ${now}::bigint - rate_start > 3600000 THEN ${now}::bigint ELSE rate_start END,
      rate_count = CASE WHEN ${now}::bigint - rate_start > 3600000 THEN 1 ELSE rate_count + 1 END
    WHERE bot_id = ${botId} AND chat_id = ${cid}
      AND (${now}::bigint - rate_start > 3600000 OR rate_count < ${limit})
    RETURNING rate_count`;
  return Boolean(r);
}

// Telegram bir xabarni ikki marta yuborsa, bir marta ishlaymiz
export async function markUpdate(botId, updateId) {
  const sql = await q();
  const rows = await sql`
    INSERT INTO tg_updates (bot_id, update_id) VALUES (${botId}, ${updateId})
    ON CONFLICT DO NOTHING RETURNING update_id`;
  return rows.length > 0;
}

export async function cleanupUpdates() {
  const sql = await q();
  await sql`DELETE FROM tg_updates WHERE created_at < now() - interval '3 days'`;
}
