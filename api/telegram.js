// Javobni darhol qaytarib, ishni fonda davom ettirish.
// Vercel'da funksiya javobdan keyin ham ishni tugatadi; oddiy Node serverda (Render) va'da o'zi davom etadi.
import { waitUntil as vercelWaitUntil } from '@vercel/functions';
const waitUntil = (p) => { p.catch(() => {}); try { vercelWaitUntil(p); } catch { /* Vercel emas */ } };
import { getBotById, clearHistory, getChatPrefs, takeRateSlot, markUpdate, cleanupUpdates, DEFAULT_DOC_SETTINGS } from '../lib/db.js';
import { decrypt, safeEqual } from '../lib/crypto.js';
import { runAgent } from '../lib/agent.js';
import { tg, sendText, sendFile, sendPhoto, downloadFile } from '../lib/telegram.js';
import { guessMime } from '../lib/files.js';


const ok = () => new Response('ok', { status: 200 });

function defaultWelcome(bot, firstName) {
  return [
    `Assalomu alaykum${firstName ? `, ${firstName}` : ''}! Men **${bot.name}** — shaxsiy AI yordamchingizman.`,
    '',
    'Men nimalar qila olaman:',
    '• Savollaringizga javob beraman, matn yozaman, tarjima qilaman',
    '• 📄 Word (DOCX) va PDF hujjat tayyorlayman: referat, maqola, ariza, xat',
    '• 📊 PowerPoint taqdimot (PPTX) va Excel jadval (XLSX) yarataman',
    '• 🖼 Rasm chizaman',
    '• 📎 Siz yuborgan PDF, Word, Excel fayl va rasmlarni o\'qib, xulosa qilaman',
    '• 🎙 Ovozli xabaringizni tushunaman',
    '',
    'Hujjat uchun shrift, o\'lcham, sahifa raqami kabi talablaringizni yozsangiz, shunday qilaman.',
    'Misol: "Iqtisodiyot fanidan 10 betlik referat yozib ber, Times New Roman 14"',
    '',
    'Buyruqlar: /yangi — yangi suhbat, /sozlamalar — hujjat sozlamalari, /yordam',
  ].join('\n');
}

function isAllowed(bot, from) {
  const list = String(bot.allowed_users || '').split(/[\s,;]+/).map((x) => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
  if (!list.length) return true;
  return list.includes(String(from?.id)) || (from?.username && list.includes(from.username.toLowerCase()));
}

async function handleUpdate(bot, update) {
  const msg = update.message;
  if (!msg || !msg.chat) return;
  const token = decrypt(bot.tg_token_enc);
  const chatId = msg.chat.id;
  const isPrivate = msg.chat.type === 'private';
  let text = msg.text || msg.caption || '';
  const uname = (bot.tg_username || '').toLowerCase();

  if (!isPrivate) {
    const mentioned = uname && text.toLowerCase().includes(`@${uname}`);
    const replyToBot = msg.reply_to_message?.from?.username?.toLowerCase() === uname;
    if (!mentioned && !replyToBot) return;
    if (uname) text = text.replace(new RegExp(`@${uname}`, 'ig'), '').trim();
  }

  if (!isAllowed(bot, msg.from)) {
    await sendText(token, chatId, `Kechirasiz, bu bot shaxsiy. Egasi sizga ruxsat bermagan.\nSizning Telegram ID raqamingiz: ${msg.from?.id}`);
    return;
  }

  const cmd = text.startsWith('/') ? text.split(/\s|@/)[0].toLowerCase() : '';
  const chatKey = `tg:${chatId}`;
  if (cmd === '/start') {
    await sendText(token, chatId, bot.welcome || defaultWelcome(bot, msg.from?.first_name));
    return;
  }
  if (cmd === '/yangi' || cmd === '/new' || cmd === '/clear') {
    await clearHistory(bot.id, chatKey);
    await sendText(token, chatId, 'Yangi suhbat boshlandi. Oldingi gaplar xotiradan o\'chirildi ✅');
    return;
  }
  if (cmd === '/yordam' || cmd === '/help') {
    await sendText(token, chatId, defaultWelcome(bot, msg.from?.first_name));
    return;
  }
  if (cmd === '/sozlamalar' || cmd === '/settings') {
    const prefs = await getChatPrefs(bot.id, chatKey);
    const s = { ...DEFAULT_DOC_SETTINGS, ...(bot.doc_settings || {}), ...(prefs.doc_settings || {}) };
    await sendText(token, chatId, [
      '**Hujjat sozlamalari** (siz uchun):',
      `• Shrift: ${s.font}, ${s.font_size} pt`,
      `• Qator oralig'i: ${s.line_spacing}`,
      `• Hoshiyalar (sm): yuqori ${s.margins_cm.top}, pastki ${s.margins_cm.bottom}, chap ${s.margins_cm.left}, o'ng ${s.margins_cm.right}`,
      `• Tekislash: ${s.align === 'justify' ? 'ikki tomonga' : s.align}, xatboshi ${s.first_line_indent_cm} sm`,
      `• Sahifa raqami: ${s.page_numbers ? `bor (${s.page_number_position})` : 'yo\'q'}`,
      `• Titul varaq: ${s.title_page ? 'bor' : 'yo\'q'}`,
      prefs.notes ? `• Eslab qolinganlar: ${prefs.notes}` : '',
      '',
      'O\'zgartirish uchun shunchaki yozing, masalan: "bundan keyin Arial 12, sahifa raqamisiz qil".',
    ].filter(Boolean).join('\n'));
    return;
  }

  // Suiste'mol himoyasi: bir chatdan soatiga 60 tagacha so'rov
  if (!(await takeRateSlot(bot.id, chatKey, 60))) {
    await sendText(token, chatId, 'Bir soatlik so\'rovlar chegarasiga yetdingiz. Birozdan so\'ng davom eting.');
    return;
  }

  const attachments = [];
  try {
    if (msg.photo?.length) {
      const p = msg.photo[msg.photo.length - 1];
      const f = await downloadFile(token, p.file_id);
      attachments.push({ name: 'rasm.jpg', mime: 'image/jpeg', data: f.data, kind: 'image' });
    }
    if (msg.voice || msg.audio || msg.video_note) {
      const v = msg.voice || msg.audio || msg.video_note;
      if ((v.file_size || 0) > 19 * 1024 * 1024) throw new Error('Audio juda katta');
      const f = await downloadFile(token, v.file_id);
      const mime = msg.video_note ? 'video/mp4' : (v.mime_type || 'audio/ogg');
      attachments.push({ name: v.file_name || (msg.video_note ? 'video.mp4' : 'ovoz.ogg'), mime, data: f.data, kind: msg.video_note ? 'video' : 'audio' });
    }
    if (msg.document) {
      const d = msg.document;
      if ((d.file_size || 0) > 19 * 1024 * 1024) {
        await sendText(token, chatId, 'Fayl juda katta. Telegram botlari 20 MB gacha faylni yuklab ola oladi.');
        return;
      }
      const f = await downloadFile(token, d.file_id);
      attachments.push({ name: d.file_name || 'fayl', mime: d.mime_type || guessMime(d.file_name), data: f.data, kind: 'document' });
    }
  } catch (e) {
    console.error('download error', e);
    await sendText(token, chatId, 'Faylni yuklab olishda xatolik bo\'ldi. Qayta yuborib ko\'ring.');
    return;
  }

  if (!text && !attachments.length) {
    if (msg.sticker) await sendText(token, chatId, '😊');
    return;
  }
  if (!text && attachments.some((a) => a.kind === 'audio' || a.kind === 'video')) text = '';

  // "yozmoqda..." holatini davomiy ko'rsatish
  let action = 'typing';
  let alive = true;
  const pulse = (async () => {
    while (alive) {
      await tg(token, 'sendChatAction', { chat_id: chatId, action }).catch(() => {});
      await new Promise((r) => setTimeout(r, 4500));
    }
  })();

  let result;
  try {
    result = await runAgent({
      bot, chatId: chatKey, userText: text, attachments, channel: 'telegram',
      onProgress: (a) => { action = a; },
    });
  } finally {
    alive = false;
  }
  await pulse.catch(() => {});

  const replyOpts = isPrivate ? {} : { reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } };
  for (const img of result.images) await sendPhoto(token, chatId, img, img.caption);
  for (const f of result.files) {
    const r = await sendFile(token, chatId, f);
    if (!r.ok) await sendText(token, chatId, `Faylni yuborib bo'lmadi: ${r.description || ''}`);
  }
  if (result.text) await sendText(token, chatId, result.text, replyOpts);
}

export async function POST(request) {
  try {
    const id = new URL(request.url).searchParams.get('id');
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return ok();
    const bot = await getBotById(id);
    if (!bot || !bot.active || !bot.tg_token_enc) return ok();
    if (!safeEqual(request.headers.get('x-telegram-bot-api-secret-token'), bot.webhook_secret)) return new Response('forbidden', { status: 403 });
    const update = await request.json().catch(() => null);
    if (!update?.update_id) return ok();
    if (!(await markUpdate(bot.id, update.update_id))) return ok(); // takroriy yuborilgan
    waitUntil(handleUpdate(bot, update).catch(async (e) => {
      console.error('handleUpdate error', e);
      try {
        const chatId = update.message?.chat?.id;
        if (chatId) await sendText(decrypt(bot.tg_token_enc), chatId, 'Kechirasiz, xatolik yuz berdi. Qayta urinib ko\'ring.');
      } catch {}
    }));
    // Eski yozuvlarni vaqti-vaqti bilan tozalash
    if (Math.random() < 0.02) waitUntil(cleanupUpdates().catch(() => {}));
    return ok();
  } catch (e) {
    console.error(e);
    return ok();
  }
}

export async function GET() {
  return new Response('Agentim Telegram webhook ishlayapti', { status: 200 });
}
