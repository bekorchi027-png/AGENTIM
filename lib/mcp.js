// MCP mijozi: foydalanuvchi qo'shgan tashqi xizmatlar (ElevenLabs va boshqalar) asboblarini chaqirish
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { decrypt } from './crypto.js';

export function validateMcpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return 'Manzil noto\'g\'ri'; }
  if (u.protocol !== 'https:') return 'Manzil https:// bilan boshlanishi kerak';
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^(\d+\.){3}\d+$/.test(h) || h.includes(':')) {
    return 'Ichki yoki IP manzillarga ruxsat yo\'q, domen nomini kiriting';
  }
  return null;
}

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} vaqti tugadi`)), ms))]);
}

function headersFor(server) {
  const headers = {};
  const value = server.auth_value_enc ? decrypt(server.auth_value_enc) : '';
  if (value) {
    const name = (server.auth_header || 'Authorization').trim();
    headers[name] = name.toLowerCase() === 'authorization' && !/^(bearer|basic)\s/i.test(value) ? `Bearer ${value}` : value;
  }
  return headers;
}

async function connect(server) {
  const url = new URL(server.url);
  const requestInit = { headers: headersFor(server) };
  const client = new Client({ name: 'agentim', version: '1.0.0' });
  try {
    await withTimeout(client.connect(new StreamableHTTPClientTransport(url, { requestInit })), 12000, 'MCP ulanish');
    return client;
  } catch (e) {
    const client2 = new Client({ name: 'agentim', version: '1.0.0' });
    await withTimeout(client2.connect(new SSEClientTransport(url, { requestInit })), 12000, 'MCP ulanish');
    return client2;
  }
}

function toolKey(i, name) {
  return `m${i}_${String(name).replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64);
}

// Barcha MCP serverlarga ulanib, asboblar ro'yxatini qaytaradi
export async function openMcp(servers) {
  const sessions = [];
  const tools = [];
  const errors = [];
  await Promise.all(servers.map(async (srv, i) => {
    try {
      const client = await connect(srv);
      const list = await withTimeout(client.listTools(), 12000, 'MCP asboblar');
      sessions.push({ srv, client });
      for (const t of (list.tools || []).slice(0, 40)) {
        tools.push({
          name: toolKey(i, t.name),
          description: `[${srv.name}] ${t.description || t.name}`.slice(0, 1000),
          parameters: t.inputSchema || { type: 'object', properties: {} },
          mcp: { client, toolName: t.name, server: srv.name },
        });
      }
    } catch (e) {
      errors.push(`${srv.name}: ${e.message}`);
    }
  }));
  return {
    tools,
    errors,
    async close() { await Promise.all(sessions.map((s) => s.client.close().catch(() => {}))); },
  };
}

// MCP natijasini matn + fayllarga ajratish
export async function callMcpTool(tool, args) {
  const res = await withTimeout(tool.mcp.client.callTool({ name: tool.mcp.toolName, arguments: args || {} }), 120000, 'MCP asbob');
  const texts = [];
  const images = [];
  const files = [];
  for (const c of res.content || []) {
    if (c.type === 'text') texts.push(c.text);
    else if (c.type === 'image' && c.data) images.push({ data: Buffer.from(c.data, 'base64'), mime: c.mimeType || 'image/png' });
    else if (c.type === 'audio' && c.data) files.push({ name: `audio.${(c.mimeType || 'audio/mpeg').split('/')[1] || 'mp3'}`, mime: c.mimeType || 'audio/mpeg', data: Buffer.from(c.data, 'base64') });
    else if (c.type === 'resource' && c.resource) {
      if (c.resource.blob) files.push({ name: (c.resource.uri || 'fayl').split('/').pop() || 'fayl', mime: c.resource.mimeType || 'application/octet-stream', data: Buffer.from(c.resource.blob, 'base64') });
      else if (c.resource.text) texts.push(c.resource.text);
    } else if (c.type === 'resource_link' && c.uri) texts.push(`Havola: ${c.uri}`);
  }
  if (res.structuredContent && !texts.length) texts.push(JSON.stringify(res.structuredContent).slice(0, 6000));
  return { isError: Boolean(res.isError), text: texts.join('\n').slice(0, 12000), images, files };
}

// Saytdagi "Tekshirish" tugmasi uchun
export async function probeMcp(server) {
  const s = await openMcp([server]);
  try {
    if (s.errors.length) return { ok: false, error: s.errors[0] };
    return { ok: true, tools: s.tools.map((t) => ({ name: t.mcp.toolName, description: (t.description || '').slice(0, 160) })) };
  } finally {
    await s.close();
  }
}
