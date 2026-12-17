// Agentning "miyasi": tizim ko'rsatmasi, asboblar va AI bilan suhbat sikli
import { runModel, AIError, PROVIDERS, botApis } from './ai.js';
import { decrypt } from './crypto.js';
import { buildDocument, countImagePrompts } from './docs.js';
import { generateImage } from './images.js';
import { openMcp, callMcpTool } from './mcp.js';
import { prepareAttachment } from './files.js';
import { DEFAULT_DOC_SETTINGS, getMcpServers, loadHistory, saveMessage, getChatPrefs, saveChatPrefs } from './db.js';

const SETTINGS_SCHEMA = {
  type: 'object',
  description: 'Formatting overrides. Only include what the user asked to change.',
  properties: {
    font: { type: 'string', description: 'Font name, e.g. "Times New Roman", "Arial"' },
    font_size: { type: 'number', description: 'Body font size in pt' },
    line_spacing: { type: 'number', description: 'Line spacing multiplier, e.g. 1, 1.15, 1.5, 2' },
    margins_cm: { type: 'object', properties: { top: { type: 'number' }, bottom: { type: 'number' }, left: { type: 'number' }, right: { type: 'number' } } },
    align: { type: 'string', enum: ['justify', 'left', 'center'] },
    first_line_indent_cm: { type: 'number' },
    page_numbers: { type: 'boolean', description: 'Show page numbers. Some documents require them, some forbid them.' },
    page_number_position: { type: 'string', enum: ['bottom-center', 'bottom-right', 'top-right'] },
    title_page: { type: 'boolean', description: 'Put title/subtitle/author on a separate cover page (no page number on it)' },
  },
};

const DOC_TOOL = {
  name: 'create_document',
  description: 'Create a downloadable file (DOCX Word, PDF, PPTX PowerPoint presentation, XLSX Excel) and send it to the user. Write complete, real content (no placeholders except for unknown personal data).',
  parameters: {
    type: 'object',
    required: ['format', 'title'],
    properties: {
      format: { type: 'string', enum: ['docx', 'pdf', 'pptx', 'xlsx'] },
      filename: { type: 'string', description: 'File name without extension' },
      title: { type: 'string' },
      subtitle: { type: 'string' },
      author: { type: 'string', description: 'Author line exactly as the user gave it. Never invent names.' },
      theme: { type: 'string', enum: ['blue', 'green', 'purple', 'red', 'orange', 'dark'], description: 'PPTX color theme' },
      settings: SETTINGS_SCHEMA,
      blocks: {
        type: 'array',
        description: 'Body for docx/pdf, in order. Paragraph text may use **bold** and *italic*.',
        items: {
          type: 'object',
          required: ['type'],
          properties: {
            type: { type: 'string', enum: ['heading', 'paragraph', 'bullets', 'numbered', 'table', 'quote', 'page_break', 'image'] },
            text: { type: 'string', description: 'heading/paragraph/quote text, or image caption' },
            level: { type: 'integer', description: 'heading level 1-3' },
            items: { type: 'array', items: { type: 'string' }, description: 'list items' },
            headers: { type: 'array', items: { type: 'string' } },
            rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
            caption: { type: 'string', description: 'table caption, e.g. "1-jadval"' },
            prompt: { type: 'string', description: 'for type=image: English image generation prompt' },
          },
        },
      },
      slides: {
        type: 'array',
        description: 'PPTX content slides (the title slide is added automatically, do not include it). Every slide must be unique: no repeated titles, bullets or ideas.',
        items: {
          type: 'object',
          required: ['title'],
          properties: {
            title: { type: 'string' },
            layout: { type: 'string', enum: ['bullets', 'two_column', 'table', 'quote', 'section'] },
            text: { type: 'string', description: 'optional short lead sentence' },
            bullets: { type: 'array', items: { type: 'string' }, description: '3-6 concise points' },
            left_title: { type: 'string' },
            left: { type: 'array', items: { type: 'string' } },
            right_title: { type: 'string' },
            right: { type: 'array', items: { type: 'string' } },
            table: { type: 'object', properties: { headers: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } } } },
            quote: { type: 'string' },
            author: { type: 'string' },
            subtitle: { type: 'string' },
            notes: { type: 'string', description: 'speaker notes' },
            image_prompt: { type: 'string', description: 'optional English prompt for an illustration on this slide (use on at most 3 slides)' },
          },
        },
      },
      sheets: {
        type: 'array',
        description: 'XLSX sheets',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            title: { type: 'string' },
            headers: { type: 'array', items: { type: 'string' } },
            rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'Cell values; numbers as plain digits; formulas start with "=" (e.g. "=SUM(B2:B10)")' },
            column_widths: { type: 'array', items: { type: 'number' } },
          },
        },
      },
    },
  },
};

const IMAGE_TOOL = {
  name: 'generate_image',
  description: 'Generate a picture from a text description and send it to the user.',
  parameters: {
    type: 'object',
    required: ['prompt'],
    properties: {
      prompt: { type: 'string', description: 'Detailed image description in English' },
      width: { type: 'integer' },
      height: { type: 'integer' },
    },
  },
};

const PREFS_TOOL = {
  name: 'save_preferences',
  description: 'Remember this user\'s lasting preferences: default document formatting and short personal notes (name, institution, group, style). Call when the user states a preference that should apply to future documents.',
  parameters: {
    type: 'object',
    properties: {
      doc_settings: SETTINGS_SCHEMA,
      notes: { type: 'string', description: 'Short facts to remember, e.g. "Ismi: Ali Valiyev, TDIU 2-kurs". Replaces previous notes.' },
    },
  },
};

function tashkentDate() {
  return new Intl.DateTimeFormat('uz-UZ', { timeZone: 'Asia/Tashkent', dateStyle: 'full', timeStyle: 'short' }).format(new Date());
}

function buildSystemPrompt(bot, prefs, mcpTools, channel) {
  const docSettings = { ...DEFAULT_DOC_SETTINGS, ...(bot.doc_settings || {}), ...(prefs.doc_settings || {}) };
  const lines = [
    channel === 'business'
      ? `You are "${bot.name}", the AI assistant of ${bot.biz_conn?.name || 'the account owner'}. You are answering in the owner's PERSONAL Telegram chats on their behalf, because the owner is away right now.`
      : `You are "${bot.name}", a personal AI assistant${channel === 'telegram' ? ' inside a Telegram bot' : ' on a website chat'}.`,
    `Current date/time (Asia/Tashkent): ${tashkentDate()}.`,
    '',
    'LANGUAGE: Default to Uzbek in Latin script with correct letters (oʻ, gʻ, sh, ch, ʼ). If the user writes in Russian, answer in Russian; if in English, answer in English. Follow the user\'s language switch.',
    'STYLE: Be friendly, clear and concise. Short paragraphs. Use **bold** sparingly. No tables in chat replies (use files for tables).',
    '',
    'ABILITIES (use them proactively when they help):',
    '- create_document: make DOCX (Word), PDF, PPTX (presentation) and XLSX (Excel) files.',
    '- generate_image: draw pictures.',
    '- Read files the user sends (PDF, Word, Excel, text, photos) and voice messages; summarize, translate, analyze, answer questions about them.',
    '- save_preferences: remember the user\'s formatting choices and personal details for next time.',
    '',
    'DOCUMENT RULES:',
    `- Default formatting: ${JSON.stringify(docSettings)}. Apply the user\'s own requests (font, size, spacing, margins, page numbering on/off, cover page) via "settings".`,
    '- Requirements differ between institutions. For a formal document (referat, mustaqil ish, kurs ishi, maqola, rasmiy xat, ariza, taqdimot) when important details are missing (author name, institution, topic scope, page or slide count, font/size, page numbers), ask ONE short message listing the defaults you will use and what you need; if the user says to just go ahead or already gave details, create it right away. Do not ask twice.',
    '- Never invent personal names, organizations or signatures; use "________" for unknown personal fields.',
    '- Write full, real, well-structured content of the requested length (a 10-page referat needs many substantial paragraphs: introduction, chapters, conclusion, references).',
    '- PPTX: every slide unique, no repeated titles, bullets or ideas across slides; 3-6 short bullets; vary layouts (bullets, two_column, table, quote, section); add speaker notes; image_prompt on at most 3 slides.',
    '- XLSX: clear headers, numbers as numbers, use formulas for totals/averages.',
    '- After a file is created, reply with a short summary (2-4 lines). Do not paste the whole content into chat.',
    '',
    'IMAGES: write the generate_image prompt in English, detailed. One image per request unless asked for more.',
  ];
  if (mcpTools.length) {
    lines.push('', 'EXTERNAL TOOLS connected by the owner (names start with m<number>_): use them when the request matches (e.g. voice/speech, video, music, search). They may spend the owner\'s credits: for expensive actions like video, confirm with the user first.');
  }
  if (channel === 'business') {
    lines.push('', 'PERSONAL CHAT MODE (most important):',
      '- Write like a short, natural chat message (1-3 sentences), in the language the person writes in. No long lists, no headings.',
      '- Earlier assistant messages in the history may be the owner\'s own replies: keep the same tone and stay consistent with them.',
      '- Never invent facts about the owner, and never promise money, prices, meetings, times or decisions on their behalf. Say the owner will answer personally later.',
      '- If someone asks whether they are talking to a bot or to the owner, answer honestly that you are the owner\'s AI assistant.',
      '- Do not create files or images unless the person clearly asks for one.');
  }
  if (prefs.notes) lines.push('', `REMEMBERED ABOUT THIS USER: ${prefs.notes}`);
  if (bot.system_prompt) lines.push('', 'OWNER INSTRUCTIONS (follow them):', bot.system_prompt);
  return lines.join('\n');
}

/**
 * Agentni ishga tushirish.
 * @returns {Promise<{text: string, files: Array, images: Array}>}
 */
export async function runAgent({ bot, chatId, userText, attachments = [], channel = 'telegram', onProgress, saveHistory = true }) {
  const apis = botApis(bot);
  const out = { text: '', files: [], images: [] };
  if (!apis.length) return { ...out, text: 'AI kaliti sozlanmagan. Saytda agent sozlamalarida API qo\'shing.', error: true };

  const [history, prefs, mcpServers] = await Promise.all([
    loadHistory(bot.id, chatId, 16),
    getChatPrefs(bot.id, chatId),
    getMcpServers(bot.id),
  ]);

  // Fayllar har bir xizmatga o'z usulida tayyorlanadi (masalan ovoz: Gemini o'zi tushunadi, Groq matnga aylantiradi)
  const preparedCache = new Map();
  async function prepareFor(api) {
    if (!preparedCache.has(api.provider)) {
      const apiKey = decrypt(api.key_enc);
      const arr = [];
      for (const a of attachments) arr.push(await prepareAttachment(a, { provider: api.provider, apiKey }));
      preparedCache.set(api.provider, arr);
    }
    return preparedCache.get(api.provider);
  }

  const mcp = mcpServers.length ? await openMcp(mcpServers) : { tools: [], errors: [], close: async () => {} };
  const tools = [DOC_TOOL, IMAGE_TOOL, PREFS_TOOL, ...mcp.tools];
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const system = buildSystemPrompt(bot, prefs, mcp.tools, channel);
  const imageBudget = { left: 4 };

  async function executeTool(name, args) {
    try {
      if (name === 'create_document') {
        onProgress?.('upload_document');
        const prompts = countImagePrompts(args).slice(0, 3);
        const imgs = [];
        for (const p of prompts) {
          try { imgs.push(await generateImage(bot, p, { width: 1024, height: 768 })); } catch { imgs.push(null); }
        }
        const doc = await buildDocument(args, { ...(bot.doc_settings || {}), ...(prefs.doc_settings || {}) }, imgs);
        out.files.push(doc);
        return `OK: "${doc.name}" fayli yaratildi va foydalanuvchiga yuboriladi.`;
      }
      if (name === 'generate_image') {
        if (imageBudget.left-- <= 0) return 'Xato: bitta javobda rasmlar soni chegarasiga yetildi.';
        onProgress?.('upload_photo');
        const img = await generateImage(bot, String(args.prompt || ''), args);
        out.images.push({ data: img.data, mime: `image/${img.type === 'jpg' ? 'jpeg' : img.type}`, caption: '' });
        return 'OK: rasm yaratildi va foydalanuvchiga yuboriladi.';
      }
      if (name === 'save_preferences') {
        const next = { ...prefs };
        if (args.doc_settings) next.doc_settings = { ...(prefs.doc_settings || {}), ...args.doc_settings };
        if (args.notes) next.notes = String(args.notes).slice(0, 1000);
        await saveChatPrefs(bot.id, chatId, next);
        Object.assign(prefs, next);
        return 'OK: eslab qolindi.';
      }
      const tool = toolMap.get(name);
      if (tool?.mcp) {
        onProgress?.('typing');
        const r = await callMcpTool(tool, args);
        for (const im of r.images) out.images.push({ data: im.data, mime: im.mime, caption: '' });
        for (const f of r.files) out.files.push(f);
        const extra = [r.images.length ? `${r.images.length} ta rasm` : '', r.files.length ? `${r.files.length} ta fayl` : ''].filter(Boolean).join(', ');
        return `${r.isError ? 'XATO: ' : ''}${r.text || 'Bajarildi.'}${extra ? `\n(${extra} foydalanuvchiga yuboriladi)` : ''}`;
      }
      return `Xato: "${name}" degan asbob yo'q.`;
    } catch (e) {
      console.error('tool error', name, e);
      return `Xato: ${e.message}`;
    }
  }

  const textForHistory = [userText, ...attachments.map((a) => `[yuborilgan fayl: ${a.name || 'fayl'}]`)].filter(Boolean).join('\n');
  // API'lar ro'yxat tartibida sinaladi: biri limitga yetsa yoki xato bersa, keyingisi xuddi shu suhbat
  // tarixi bilan javob beradi. Foydalanuvchi almashganini sezmaydi.
  let lastErr = null;
  try {
    for (const api of apis) {
      out.files.length = 0;
      out.images.length = 0;
      imageBudget.left = 4;
      try {
        const prepared = await prepareFor(api);
        const r = await runModel({
          provider: api.provider, apiKey: decrypt(api.key_enc), model: api.model || PROVIDERS[api.provider]?.defaultModel,
          baseUrl: api.base_url, system, history,
          turn: { text: userText, attachments: prepared }, tools, executeTool,
        });
        out.text = (r.text || '').trim();
        if (!out.text && !out.files.length && !out.images.length) throw new AIError('empty', { userMessage: 'AI bo\'sh javob qaytardi.' });
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        console.error(`agent error [${api.name} / ${api.provider}]`, e.message);
      }
    }
    if (lastErr) {
      out.text = lastErr instanceof AIError && lastErr.userMessage ? lastErr.userMessage : 'Kutilmagan xatolik yuz berdi. Birozdan so\'ng qayta urinib ko\'ring.';
      if (apis.length > 1) out.text = `Hozir ulangan barcha AI xizmatlari javob bermadi. ${out.text}`;
      out.error = true;
    } else {
      if (!out.text && (out.files.length || out.images.length)) out.text = 'Tayyor ✅';
    }
  } finally {
    await mcp.close();
  }

  out.historyUser = textForHistory || '(fayl)';
  if (!out.error && saveHistory) {
    await saveMessage(bot.id, chatId, 'user', textForHistory || '(fayl)');
    const fileNote = [...out.files.map((f) => `[yaratilgan fayl: ${f.name}]`), ...out.images.map(() => '[yaratilgan rasm]')].join(' ');
    await saveMessage(bot.id, chatId, 'assistant', [out.text, fileNote].filter(Boolean).join('\n'));
  }
  return out;
}
