// Oddiy Node server: Vercel'dan boshqa joyda (Render, VPS) ishlatish uchun.
// /api/* so'rovlarini api/ papkasidagi funksiyalarga yo'naltiradi, qolganini public/ dan beradi.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('./', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const ROUTES = ['auth', 'bots', 'chat', 'health', 'mcp', 'telegram'];
const modules = {};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' };
const MAX_BODY = 25 * 1024 * 1024;

async function loadRoute(name) {
  if (!modules[name]) modules[name] = await import(`./api/${name}.js`);
  return modules[name];
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function sendResponse(res, response) {
  const headers = { ...SEC };
  response.headers.forEach((v, k) => { headers[k] = v; });
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function serveStatic(req, res, pathname) {
  let p = decodeURIComponent(pathname);
  if (p.endsWith('/')) p += 'index.html';
  let file = normalize(join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403, SEC); return res.end(); }
  try {
    let st = await stat(file).catch(() => null);
    if (!st && !extname(file)) { file += '.html'; st = await stat(file).catch(() => null); }
    if (st && st.isDirectory()) { file = join(file, 'index.html'); st = await stat(file).catch(() => null); }
    if (!st) { res.writeHead(404, { ...SEC, 'content-type': 'text/plain; charset=utf-8' }); return res.end('Topilmadi'); }
    const body = await readFile(file);
    res.writeHead(200, { ...SEC, 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch { res.writeHead(500, SEC); res.end(); }
}

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || 'localhost';
    const url = new URL(req.url, `http://${host}`);
    if (url.pathname === '/healthz') { res.writeHead(200, { ...SEC, 'content-type': 'text/plain' }); return res.end('ok'); }
    const m = url.pathname.match(/^\/api\/([a-z]+)\/?$/);
    if (!m) return serveStatic(req, res, url.pathname);
    if (!ROUTES.includes(m[1])) { res.writeHead(404, SEC); return res.end(); }
    const mod = await loadRoute(m[1]);
    const handler = mod[req.method];
    if (typeof handler !== 'function') { res.writeHead(405, SEC); return res.end(); }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
    const request = new Request(`${proto}://${host}${url.pathname}${url.search}`, { method: req.method, headers, body });
    await sendResponse(res, await handler(request));
  } catch (e) {
    const tooBig = e && e.message === 'too_large';
    if (!res.headersSent) res.writeHead(tooBig ? 413 : 500, { ...SEC, 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: tooBig ? 'Fayl juda katta' : 'Server xatosi' }));
    if (!tooBig) console.error(e);
  }
});

const PORT = Number(process.env.PORT) || 3000;
server.listen(PORT, () => console.log(`Agentim ${PORT}-portda ishlayapti`));
