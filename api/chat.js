// Saytdagi chat: bot egasi agent bilan to'g'ridan-to'g'ri brauzerda gaplashadi
import { getBotById, clearHistory, loadHistory } from '../lib/db.js';
import { runAgent } from '../lib/agent.js';
import { json, err, readJson, currentUser, sameOrigin } from '../lib/http.js';
import { guessMime } from '../lib/files.js';


async function ownBot(userId, id) {
  const b = await getBotById(id);
  return b && b.user_id === userId ? b : null;
}

export async function GET(request) {
  try {
    const user = await currentUser(request);
    if (!user) return err('Kirish talab qilinadi', 401);
    const botId = new URL(request.url).searchParams.get('bot');
    const bot = await ownBot(user.id, botId);
    if (!bot) return err('Bot topilmadi', 404);
    const history = await loadHistory(bot.id, `web:${user.id}`, 40);
    return json({ ok: true, history });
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
    const bot = await ownBot(user.id, body.bot_id);
    if (!bot) return err('Bot topilmadi', 404);
    const chatId = `web:${user.id}`;
    if (body.action === 'clear') {
      await clearHistory(bot.id, chatId);
      return json({ ok: true });
    }
    const text = String(body.message || '').slice(0, 20000);
    const attachments = (Array.isArray(body.files) ? body.files : []).slice(0, 4).map((f) => ({
      name: String(f.name || 'fayl').slice(0, 120),
      mime: f.mime || guessMime(f.name),
      data: Buffer.from(String(f.data || ''), 'base64'),
      kind: String(f.mime || '').startsWith('audio/') ? 'audio' : 'document',
    })).filter((a) => a.data.length);
    if (!text && !attachments.length) return err('Xabar bo\'sh');
    const r = await runAgent({ bot, chatId, userText: text, attachments, channel: 'web' });
    return json({
      ok: true,
      text: r.text,
      files: r.files.map((f) => ({ name: f.name, mime: f.mime, data: Buffer.from(f.data).toString('base64') })),
      images: r.images.map((i) => ({ mime: i.mime, data: Buffer.from(i.data).toString('base64') })),
    });
  } catch (e) {
    console.error(e);
    return err(`Server xatosi: ${e.message}`, 500);
  }
}
