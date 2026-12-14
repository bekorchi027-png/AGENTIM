// Ma'lumotlar bazasi: Google Firebase Firestore (bepul Spark tarifi)
// Kalit Vercel'dagi FIREBASE_SERVICE_ACCOUNT o'zgaruvchisidan olinadi (JSON yoki base64 JSON).
import crypto from 'node:crypto';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';

let _db;

function readServiceAccount() {
  let raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT sozlanmagan');
  if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
  const sa = JSON.parse(raw);
  if (sa.private_key) sa.private_key = sa.private_key.replace(/\\n/g, '\n');
  return sa;
}

export function db() {
  if (!_db) {
    const app = getApps()[0] || initializeApp({ credential: cert(readServiceAccount()) });
    _db = getFirestore(app);
    try { _db.settings({ ignoreUndefinedProperties: true }); } catch {}
  }
  return _db;
}

export function dbConfigured() {
  return Boolean((process.env.FIREBASE_SERVICE_ACCOUNT || '').trim());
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

// Firestore Timestamp -> Date
function plain(snap) {
  if (!snap?.exists) return null;
  const d = snap.data();
  for (const k of Object.keys(d)) if (d[k] instanceof Timestamp) d[k] = d[k].toDate();
  return { id: snap.id, ...d };
}
const col = (name) => db().collection(name);
const botRef = (id) => col('bots').doc(String(id));
const chatRef = (botId, chatId) => botRef(botId).collection('chats').doc(String(chatId).replace(/\//g, '_'));

// ---------- Foydalanuvchilar ----------
export async function getUser(id) {
  if (!id) return null;
  return plain(await col('users').doc(String(id)).get());
}

export async function findUserByEmail(email) {
  const idx = await col('user_emails').doc(email).get();
  if (!idx.exists) return null;
  return getUser(idx.data().user_id);
}

export async function createUser({ email, pass_hash, name }) {
  const id = crypto.randomUUID();
  const now = new Date();
  try {
    await db().runTransaction(async (t) => {
      const eRef = col('user_emails').doc(email);
      const e = await t.get(eRef);
      if (e.exists) throw Object.assign(new Error('exists'), { code: 'EMAIL_EXISTS' });
      t.create(eRef, { user_id: id, created_at: now });
      t.create(col('users').doc(id), { email, pass_hash, name, role: 'user', failed_logins: 0, locked_until: null, last_login: now, created_at: now });
    });
  } catch (e) {
    if (e.code === 'EMAIL_EXISTS') return null;
    throw e;
  }
  return { id, email, name, role: 'user' };
}

export async function updateUser(id, patch) {
  await col('users').doc(String(id)).update(patch);
}

// ---------- Botlar ----------
export async function getBotById(id) {
  if (!id || !/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  return plain(await botRef(id).get());
}

export async function listBotsByUser(userId) {
  const snap = await col('bots').where('user_id', '==', userId).get();
  return snap.docs.map(plain).sort((a, b) => (a.created_at?.getTime?.() || 0) - (b.created_at?.getTime?.() || 0));
}

export async function findBotByTgId(tgBotId) {
  const snap = await col('bots').where('tg_bot_id', '==', String(tgBotId)).limit(5).get();
  return snap.docs.map(plain);
}

export async function saveBot(values, isNew) {
  const ref = botRef(values.id);
  const now = new Date();
  if (isNew) await ref.create({ ...values, created_at: now, updated_at: now, stats_messages: 0, stats_chats: 0 });
  else await ref.set({ ...values, updated_at: now }, { merge: true });
  return plain(await ref.get());
}

export async function deleteBot(id) {
  await db().recursiveDelete(botRef(id));
}

export async function countBots() {
  const s = await col('bots').count().get();
  return s.data().count;
}

// ---------- MCP xizmatlar ----------
const mcpCol = (botId) => botRef(botId).collection('mcp_servers');

export async function listMcp(botId) {
  const snap = await mcpCol(botId).get();
  return snap.docs.map(plain).sort((a, b) => (a.created_at?.getTime?.() || 0) - (b.created_at?.getTime?.() || 0));
}

export async function getMcpServers(botId) {
  return (await listMcp(botId)).filter((s) => s.enabled);
}

export async function getMcp(botId, id) {
  if (!id) return null;
  return plain(await mcpCol(botId).doc(String(id)).get());
}

export async function saveMcp(botId, id, values) {
  const ref = id ? mcpCol(botId).doc(String(id)) : mcpCol(botId).doc();
  if (id) await ref.set(values, { merge: true });
  else await ref.create({ ...values, created_at: new Date() });
  return plain(await ref.get());
}

export async function deleteMcp(botId, id) {
  await mcpCol(botId).doc(String(id)).delete();
}

// ---------- Suhbat xotirasi ----------
let seq = 0;
export async function loadHistory(botId, chatId, limit = 16) {
  const snap = await chatRef(botId, chatId).collection('messages').orderBy('ts', 'desc').limit(limit).get();
  return snap.docs.map((d) => ({ role: d.get('role'), content: d.get('content') })).reverse();
}

export async function saveMessage(botId, chatId, role, content) {
  if (!content) return;
  const now = new Date();
  const ts = now.getTime() + ((seq = (seq + 1) % 1000) / 1000);
  const cRef = chatRef(botId, chatId);
  await cRef.collection('messages').add({ role, content: String(content).slice(0, 20000), ts, created_at: now });
  if (role === 'user') {
    const firstTime = await db().runTransaction(async (t) => {
      const s = await t.get(cRef);
      const isNew = !s.exists || !s.get('user_messages');
      t.set(cRef, { last_at: now, user_messages: FieldValue.increment(1), ...(isNew ? { created_at: now } : {}) }, { merge: true });
      return isNew;
    });
    await botRef(botId).set({ stats_messages: FieldValue.increment(1), last_at: now, ...(firstTime ? { stats_chats: FieldValue.increment(1) } : {}) }, { merge: true });
  }
}

async function deleteQueryBatch(query) {
  for (;;) {
    const snap = await query.limit(300).get();
    if (snap.empty) return;
    const batch = db().batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

export async function clearHistory(botId, chatId) {
  await deleteQueryBatch(chatRef(botId, chatId).collection('messages'));
}

export async function clearAllHistory(botId) {
  const chats = await botRef(botId).collection('chats').listDocuments();
  for (const c of chats) await db().recursiveDelete(c);
  await botRef(botId).set({ stats_messages: 0, stats_chats: 0 }, { merge: true });
}

export async function getChatPrefs(botId, chatId) {
  const s = await chatRef(botId, chatId).get();
  return (s.exists && s.get('prefs')) || {};
}

export async function saveChatPrefs(botId, chatId, prefs) {
  await chatRef(botId, chatId).set({ prefs, updated_at: new Date() }, { merge: true });
}

// Bir chatdan soatiga `limit` tagacha so'rov. true = ruxsat, false = chegara.
export async function takeRateSlot(botId, chatId, limit = 60) {
  const ref = chatRef(botId, chatId);
  return db().runTransaction(async (t) => {
    const s = await t.get(ref);
    const now = Date.now();
    const start = s.exists ? Number(s.get('rate_start') || 0) : 0;
    const count = s.exists ? Number(s.get('rate_count') || 0) : 0;
    if (now - start > 3600_000) {
      t.set(ref, { rate_start: now, rate_count: 1 }, { merge: true });
      return true;
    }
    if (count >= limit) return false;
    t.set(ref, { rate_count: count + 1 }, { merge: true });
    return true;
  });
}

// Telegram bir xabarni ikki marta yuborsa, bir marta ishlaymiz
export async function markUpdate(botId, updateId) {
  const ref = col('tg_updates').doc(`${botId}_${updateId}`);
  return ref.create({ bot_id: botId, created_at: new Date() }).then(() => true).catch((e) => {
    if (e.code === 6 || /already exists/i.test(e.message)) return false;
    throw e;
  });
}

export async function cleanupUpdates() {
  const cutoff = new Date(Date.now() - 3 * 86400_000);
  const snap = await col('tg_updates').where('created_at', '<', cutoff).limit(300).get();
  if (snap.empty) return;
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}
