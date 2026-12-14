// Foydalanuvchi yuborgan fayllarni AI tushunadigan ko'rinishga keltirish
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import { extractText, getDocumentProxy } from 'unpdf';
import { transcribeGroq } from './ai.js';

const MAX_TEXT = 60000;

function extOf(name) {
  return String(name || '').split('.').pop().toLowerCase();
}

export function guessMime(name, fallback) {
  const e = extOf(name);
  const map = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', txt: 'text/plain', csv: 'text/csv', md: 'text/markdown', json: 'application/json', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', ogg: 'audio/ogg', oga: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav' };
  return map[e] || fallback || 'application/octet-stream';
}

async function xlsxToText(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const out = [];
  wb.eachSheet((ws) => {
    out.push(`## Varaq: ${ws.name}`);
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = (row.values || []).slice(1).map((v) => {
        if (v == null) return '';
        if (typeof v === 'object') return v.result ?? v.text ?? (v.richText ? v.richText.map((r) => r.text).join('') : JSON.stringify(v));
        return String(v);
      });
      out.push(vals.join(' | '));
    });
  });
  return out.join('\n');
}

async function pdfToText(buf) {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

// attachment: { name, mime, data(Buffer), kind: image|audio|document }
// Natija: AI'ga beriladigan qism { kind, mime, name, inline, data(base64) | text }
export async function prepareAttachment(att, { provider, apiKey }) {
  const name = att.name || 'fayl';
  const mime = att.mime || guessMime(name);
  const e = extOf(name);
  const isGemini = provider === 'gemini';
  if (att.data.length > 19 * 1024 * 1024) return { kind: 'note', text: `(${name} fayli juda katta, 19 MB dan oshmasin)`, name };

  if (mime.startsWith('image/')) {
    return { kind: 'image', mime: mime === 'image/jpg' ? 'image/jpeg' : mime, name, inline: true, data: att.data.toString('base64') };
  }
  if (mime.startsWith('video/') || att.kind === 'video') {
    if (isGemini) return { kind: 'video', mime: 'video/mp4', name, inline: true, data: att.data.toString('base64') };
    return { kind: 'note', name, text: '(Video xabarni tushunish uchun Gemini kaliti kerak)' };
  }
  if (mime.startsWith('audio/') || att.kind === 'audio') {
    if (isGemini) return { kind: 'audio', mime: mime.startsWith('audio/') ? mime : 'audio/ogg', name, inline: true, data: att.data.toString('base64') };
    if (provider === 'groq') {
      try {
        const text = await transcribeGroq(apiKey, att.data, name.includes('.') ? name : `${name}.ogg`, mime);
        return { kind: 'text', name: 'ovozli xabar', text: `Foydalanuvchi ovozli xabari matni: ${text}` };
      } catch (e2) {
        return { kind: 'note', name, text: '(Ovozli xabarni matnga aylantirib bo\'lmadi)' };
      }
    }
    return { kind: 'note', name, text: '(Ovozli xabarlarni tushunish uchun Gemini yoki Groq kaliti kerak)' };
  }
  if (mime === 'application/pdf' || e === 'pdf') {
    if (isGemini) return { kind: 'pdf', mime: 'application/pdf', name, inline: true, data: att.data.toString('base64') };
    const text = await pdfToText(att.data).catch(() => '');
    return { kind: 'text', name, text: (text || '(PDF ichidan matn topilmadi)').slice(0, MAX_TEXT) };
  }
  if (e === 'docx') {
    const { value } = await mammoth.extractRawText({ buffer: att.data });
    return { kind: 'text', name, text: value.slice(0, MAX_TEXT) };
  }
  if (e === 'xlsx') {
    const text = await xlsxToText(att.data).catch(() => '(Excel faylni o\'qib bo\'lmadi)');
    return { kind: 'text', name, text: text.slice(0, MAX_TEXT) };
  }
  if (mime.startsWith('text/') || ['txt', 'csv', 'md', 'json', 'html', 'xml', 'js', 'py'].includes(e)) {
    return { kind: 'text', name, text: att.data.toString('utf8').slice(0, MAX_TEXT) };
  }
  return { kind: 'note', name, text: `(${name}: bu turdagi faylni o'qiy olmayman. PDF, Word, Excel, matn, rasm yoki ovoz yuboring)` };
}
