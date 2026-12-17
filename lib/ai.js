// AI provayderlar: Google Gemini (asosiy) va OpenAI-mos API'lar (Groq, OpenRouter, boshqalar)

export const PROVIDERS = {
  // Lite model: yengilroq, kam band bo'ladi va bepul limiti kattaroq
  gemini: { label: 'Google Gemini', defaultModel: 'gemini-flash-lite-latest' },
  groq: { label: 'Groq', defaultModel: 'openai/gpt-oss-120b', baseUrl: 'https://api.groq.com/openai/v1' },
  openrouter: { label: 'OpenRouter', defaultModel: 'openrouter/free', baseUrl: 'https://openrouter.ai/api/v1' },
  cerebras: { label: 'Cerebras', defaultModel: 'gpt-oss-120b', baseUrl: 'https://api.cerebras.ai/v1' },
  mistral: { label: 'Mistral', defaultModel: 'mistral-small-latest', baseUrl: 'https://api.mistral.ai/v1' },
  custom: { label: 'OpenAI-mos (boshqa)', defaultModel: '', baseUrl: '' },
};

const GEMINI_FALLBACKS = ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash'];

export class AIError extends Error {
  constructor(message, { status, userMessage } = {}) {
    super(message);
    this.status = status;
    this.userMessage = userMessage;
  }
}

async function fetchJson(url, opts, timeoutMs = 120000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { ok: res.ok, status: res.status, json };
  } catch (e) {
    if (e.name === 'AbortError') throw new AIError('timeout', { userMessage: 'AI javob berishga juda uzoq vaqt sarfladi. Iltimos, qayta urinib ko\'ring.' });
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function friendlyError(status, body, provider) {
  const msg = body?.error?.message || body?.message || body?.raw || '';
  if (status === 429) return 'AI xizmatining bepul limiti vaqtincha tugadi. Bir oz kutib, qayta yozing.';
  if (status === 401 || status === 403 || /API key not valid|invalid api key|invalid_api_key/i.test(msg)) return `${PROVIDERS[provider]?.label || 'AI'} kaliti noto'g'ri yoki faol emas. Saytda kalitni tekshiring.`;
  if (status >= 500) return 'AI xizmatida vaqtinchalik nosozlik. Birozdan so\'ng qayta urinib ko\'ring.';
  return `AI xatosi: ${String(msg).slice(0, 300)}`;
}

// ---------- JSON Schema -> Gemini schema ----------
const GEMINI_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf']);

export function toGeminiSchema(schema, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 12) return { type: 'string' };
  const out = {};
  let type = schema.type;
  if (Array.isArray(type)) {
    const nn = type.filter((t) => t !== 'null');
    if (type.includes('null')) out.nullable = true;
    type = nn[0] || 'string';
  }
  if (!type) {
    if (schema.properties) type = 'object';
    else if (schema.items) type = 'array';
    else if (schema.anyOf || schema.oneOf) {
      const opts = (schema.anyOf || schema.oneOf).filter((o) => o && o.type !== 'null');
      return toGeminiSchema({ ...opts[0], description: schema.description || opts[0]?.description }, depth + 1);
    } else type = 'string';
  }
  if (type === 'integer' || type === 'number' || type === 'string' || type === 'boolean' || type === 'object' || type === 'array') out.type = type;
  else out.type = 'string';
  if (schema.description) out.description = String(schema.description).slice(0, 1000);
  if (Array.isArray(schema.enum) && out.type === 'string') out.enum = schema.enum.map(String);
  if (out.type === 'string' && (schema.format === 'enum' || schema.format === 'date-time')) out.format = schema.format;
  if (out.type === 'object') {
    const props = schema.properties || {};
    const keys = Object.keys(props);
    if (keys.length) {
      out.properties = {};
      for (const k of keys) out.properties[k] = toGeminiSchema(props[k], depth + 1);
      if (Array.isArray(schema.required)) out.required = schema.required.filter((r) => keys.includes(r));
    }
  }
  if (out.type === 'array') out.items = toGeminiSchema(schema.items || { type: 'string' }, depth + 1);
  for (const k of Object.keys(out)) if (!GEMINI_KEYS.has(k)) delete out[k];
  return out;
}

function cleanJsonSchema(schema) {
  const s = JSON.parse(JSON.stringify(schema || { type: 'object', properties: {} }));
  delete s.$schema;
  if (!s.type) s.type = 'object';
  if (s.type === 'object' && !s.properties) s.properties = {};
  return s;
}

// ---------- Gemini ----------
async function geminiCall({ apiKey, model, body }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  return fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body) });
}

function geminiUserParts(turn) {
  const parts = [];
  for (const a of turn.attachments || []) {
    if (a.inline && a.data) parts.push({ inlineData: { mimeType: a.mime, data: a.data } });
    else if (a.text) parts.push({ text: `[Fayl: ${a.name || 'fayl'}]\n${a.text}` });
  }
  parts.push({ text: turn.text || '(fayl yuborildi)' });
  return parts;
}

async function runGemini({ apiKey, model, system, history, turn, tools, executeTool, maxRounds = 6 }) {
  const contents = [];
  for (const m of history) contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
  contents.push({ role: 'user', parts: geminiUserParts(turn) });
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: { temperature: 0.7, maxOutputTokens: 32768 },
    safetySettings: [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
    ],
  };
  if (tools.length) body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: toGeminiSchema(t.parameters) })) }];

  const candidates = [model, ...GEMINI_FALLBACKS.filter((m) => m !== model)];
  let activeModel = candidates.shift();
  let finalText = '';
  for (let round = 0; round <= maxRounds; round++) {
    let r = await geminiCall({ apiKey, model: activeModel, body });
    while (!r.ok && (r.status === 404 || (r.status === 400 && /not found|not supported/i.test(r.json?.error?.message || ''))) && candidates.length) {
      activeModel = candidates.shift();
      r = await geminiCall({ apiKey, model: activeModel, body });
    }
    // Band (503), limit (429) yoki ichki xato (500) bo'lsa: avval shu modelni bir marta qayta urinamiz,
    // keyin boshqa Gemini modellariga o'tamiz (ularning limiti va yuklamasi alohida)
    if (!r.ok && [500, 503].includes(r.status)) {
      await new Promise((res) => setTimeout(res, 1500));
      r = await geminiCall({ apiKey, model: activeModel, body });
    }
    while (!r.ok && [429, 500, 503].includes(r.status) && candidates.length) {
      activeModel = candidates.shift();
      r = await geminiCall({ apiKey, model: activeModel, body });
    }
    if (!r.ok) throw new AIError(`gemini ${r.status}: ${JSON.stringify(r.json).slice(0, 500)}`, { status: r.status, userMessage: friendlyError(r.status, r.json, 'gemini') });
    const cand = r.json.candidates?.[0];
    if (!cand) {
      const reason = r.json.promptFeedback?.blockReason;
      throw new AIError('no candidate', { userMessage: reason ? 'Bu so\'rovga javob bera olmayman (xavfsizlik filtri).' : 'AI bo\'sh javob qaytardi. Qayta urinib ko\'ring.' });
    }
    const parts = cand.content?.parts || [];
    const calls = parts.filter((p) => p.functionCall);
    const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('');
    if (!calls.length || round === maxRounds) {
      finalText = text || finalText;
      if (!finalText && cand.finishReason && cand.finishReason !== 'STOP') finalText = cand.finishReason === 'MAX_TOKENS' ? 'Javob juda uzun bo\'lib ketdi. Iltimos, so\'rovni qisqaroq qiling.' : 'Javob to\'xtatildi. Boshqacha so\'rab ko\'ring.';
      break;
    }
    if (text) finalText = text;
    contents.push({ role: 'model', parts });
    const responses = [];
    for (const p of calls) {
      const { name, args, id } = p.functionCall;
      const result = await executeTool(name, args || {});
      const fr = { name, response: { result } };
      if (id) fr.id = id;
      responses.push({ functionResponse: fr });
    }
    contents.push({ role: 'user', parts: responses });
  }
  return { text: finalText, model: activeModel };
}

// ---------- OpenAI-mos (Groq, OpenRouter, ...) ----------
function oaUserContent(turn, supportsVision) {
  const extras = [];
  const images = [];
  for (const a of turn.attachments || []) {
    if (a.kind === 'image' && a.data && supportsVision) images.push({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${a.data}` } });
    else if (a.text) extras.push(`[Fayl: ${a.name || 'fayl'}]\n${a.text}`);
  }
  const text = [...extras, turn.text || '(fayl yuborildi)'].join('\n\n');
  if (!images.length) return text;
  return [{ type: 'text', text }, ...images];
}

async function runOpenAI({ provider, apiKey, model, baseUrl, system, history, turn, tools, executeTool, maxRounds = 6 }) {
  const base = (baseUrl || PROVIDERS[provider]?.baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new AIError('no base url', { userMessage: 'AI manzili (Base URL) ko\'rsatilmagan.' });
  const hasImage = (turn.attachments || []).some((a) => a.kind === 'image');
  const messages = [{ role: 'system', content: system }];
  for (const m of history) messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
  messages.push({ role: 'user', content: oaUserContent(turn, true) });
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` };
  if (provider === 'openrouter') { headers['HTTP-Referer'] = process.env.APP_URL || 'https://agentim.vercel.app'; headers['X-Title'] = 'Agentim'; }
  const toolDefs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: cleanJsonSchema(t.parameters) } }));
  let finalText = '';
  let visionTried = false;
  for (let round = 0; round <= maxRounds; round++) {
    const body = { model, messages, temperature: 0.7 };
    if (toolDefs.length && round < maxRounds) { body.tools = toolDefs; body.tool_choice = 'auto'; }
    let r = await fetchJson(`${base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!r.ok && hasImage && !visionTried && r.status === 400) {
      // model rasmni qabul qilmasa — rasmsiz qayta yuboramiz
      visionTried = true;
      messages[messages.length - 1] = { role: 'user', content: oaUserContent(turn, false) + '\n\n(Eslatma: bu model rasmni ko\'ra olmaydi. Rasmni o\'qish uchun Gemini kalitidan foydalaning.)' };
      r = await fetchJson(`${base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify({ ...body, messages }) });
    }
    if (!r.ok) throw new AIError(`${provider} ${r.status}: ${JSON.stringify(r.json).slice(0, 500)}`, { status: r.status, userMessage: friendlyError(r.status, r.json, provider) });
    const msg = r.json.choices?.[0]?.message;
    if (!msg) throw new AIError('empty', { userMessage: 'AI bo\'sh javob qaytardi.' });
    const calls = msg.tool_calls || [];
    if (!calls.length) { finalText = msg.content || finalText; break; }
    if (msg.content) finalText = msg.content;
    messages.push({ role: 'assistant', content: msg.content || null, tool_calls: calls });
    for (const c of calls) {
      let args = {};
      try { args = JSON.parse(c.function?.arguments || '{}'); } catch { args = {}; }
      const result = await executeTool(c.function?.name, args);
      messages.push({ role: 'tool', tool_call_id: c.id, content: typeof result === 'string' ? result : JSON.stringify(result) });
    }
  }
  return { text: finalText, model };
}

export async function runModel(opts) {
  if (opts.provider === 'gemini') return runGemini(opts);
  return runOpenAI(opts);
}

// Kalitni tekshirish (saytda saqlashda)
export async function testKey({ provider, apiKey, model, baseUrl }) {
  if (provider === 'gemini') {
    const r = await fetchJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': apiKey } }, 20000);
    if (!r.ok) return { ok: false, error: friendlyError(r.status, r.json, 'gemini') };
    const names = (r.json.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
    const want = model || PROVIDERS.gemini.defaultModel;
    const chosen = names.includes(want) ? want : GEMINI_FALLBACKS.find((m) => names.includes(m)) || names.find((n) => /flash/.test(n)) || names[0];
    return { ok: true, model: chosen, models: names.filter((n) => /gemini/.test(n)).slice(0, 40) };
  }
  const base = (baseUrl || PROVIDERS[provider]?.baseUrl || '').replace(/\/+$/, '');
  if (!base) return { ok: false, error: 'Base URL kerak' };
  if (provider === 'openrouter') {
    // OpenRouter model ro'yxatini kalitsiz ham beradi, shuning uchun kalitni alohida tekshiramiz
    const k = await fetchJson(`${base}/key`, { headers: { authorization: `Bearer ${apiKey}` } }, 20000);
    if (!k.ok) return { ok: false, error: friendlyError(k.status, k.json, provider) };
  }
  const r = await fetchJson(`${base}/models`, { headers: { authorization: `Bearer ${apiKey}` } }, 20000);
  if (!r.ok) return { ok: false, error: friendlyError(r.status, r.json, provider) };
  const ids = (r.json.data || []).map((m) => m.id);
  const want = model || PROVIDERS[provider]?.defaultModel;
  const chosen = !ids.length || ids.includes(want) ? want : ids[0];
  return { ok: true, model: chosen, models: ids.slice(0, 80) };
}

// Ovozni matnga aylantirish (Groq Whisper) — Gemini bo'lmagan provayderlar uchun
export async function transcribeGroq(apiKey, buffer, filename = 'audio.ogg', mime = 'audio/ogg') {
  const fd = new FormData();
  fd.append('file', new Blob([buffer], { type: mime }), filename);
  fd.append('model', 'whisper-large-v3-turbo');
  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: fd });
  if (!res.ok) throw new Error(`whisper ${res.status}`);
  const j = await res.json();
  return j.text || '';
}

// ---------- Bir nechta API (foydalanuvchi nomini o'zi yozadi) ----------

// Botning API ro'yxati. Eski botlarda bitta provider/api_key bo'lgan: uni ro'yxatning yagona qatori qilib qaytaramiz.
export function botApis(bot) {
  if (Array.isArray(bot?.apis) && bot.apis.length) return bot.apis;
  if (bot?.api_key_enc) {
    const provider = bot.provider || 'gemini';
    return [{ id: 'main', name: PROVIDERS[provider]?.label || provider, provider, model: bot.model || '', base_url: bot.base_url || null, key_enc: bot.api_key_enc }];
  }
  return [];
}

// Kalit ko'rinishi va yozilgan nomdan xizmat turini aniqlash
export function detectProvider(name, key) {
  const k = String(key || '').trim();
  if (/^AIza[0-9A-Za-z_-]{20,}$/.test(k)) return 'gemini';
  if (/^gsk_/.test(k)) return 'groq';
  if (/^sk-or-/.test(k)) return 'openrouter';
  if (/^csk-/.test(k)) return 'cerebras';
  const n = String(name || '').toLowerCase();
  const byName = [[/gemini|google|ai ?studio/, 'gemini'], [/groq/, 'groq'], [/open ?router/, 'openrouter'], [/cerebras/, 'cerebras'], [/mistral/, 'mistral']];
  for (const [re, id] of byName) if (re.test(n)) return id;
  return null;
}

// Nom + kalitdan ishlaydigan API'ni aniqlab, tekshiradi
export async function resolveApi({ name, apiKey, model }) {
  const nm = String(name || '').trim();
  if (/^https:\/\//i.test(nm)) {
    const baseUrl = nm.replace(/\/+$/, '');
    const r = await testKey({ provider: 'custom', apiKey, model, baseUrl });
    return r.ok ? { ...r, provider: 'custom', baseUrl } : r;
  }
  const guess = detectProvider(nm, apiKey);
  const order = guess ? [guess] : ['gemini', 'groq', 'openrouter', 'cerebras', 'mistral'];
  let first = null;
  for (const provider of order) {
    const r = await testKey({ provider, apiKey, model: guess ? model : undefined }).catch((e) => ({ ok: false, error: e.message }));
    if (r.ok) return { ...r, provider, baseUrl: null };
    first = first || r;
  }
  if (guess) return { ok: false, error: first?.error || 'Kalit ishlamadi' };
  return { ok: false, error: 'Bu kalit qaysi xizmatniki ekanini aniqlab bo\'lmadi. Nomiga xizmat nomini (Gemini, Groq, OpenRouter, Cerebras, Mistral) yoki boshqa xizmat bo\'lsa, uning manzilini (https://.../v1) yozing.' };
}
