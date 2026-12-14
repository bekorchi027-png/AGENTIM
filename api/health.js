import { countBots, dbConfigured } from '../lib/db.js';
import { buildDocument } from '../lib/docs.js';

export async function GET(request) {
  const out = { ok: true, time: new Date().toISOString(), env: {
    db: dbConfigured(), enc: Boolean(process.env.ENC_KEY), session: Boolean(process.env.SESSION_SECRET),
  } };
  try {
    out.bots = await countBots();
    out.db = 'ok';
  } catch (e) {
    out.ok = false;
    out.db = `xato: ${e.message}`;
  }
  // ?docs=1 — hujjat generatorlarini tekshirish
  if (new URL(request.url).searchParams.get('docs') === '1') {
    out.docs = {};
    const blocks = [{ type: 'heading', text: 'Sinov', level: 1 }, { type: 'paragraph', text: 'Oʻzbekcha matn: gʻoya, oʻqish. Русский.' }, { type: 'table', headers: ['A', 'B'], rows: [['1', '2']] }];
    for (const format of ['docx', 'pdf', 'pptx', 'xlsx']) {
      try {
        const d = await buildDocument({ format, title: 'Sinov', blocks, slides: [{ title: 'Slayd', bullets: ['bir', 'ikki'] }], sheets: [{ name: 'V', headers: ['a'], rows: [['1']] }] }, {});
        out.docs[format] = d.data.length;
      } catch (e) {
        out.ok = false;
        out.docs[format] = `xato: ${e.message}`;
      }
    }
  }
  return new Response(JSON.stringify(out), { status: out.ok ? 200 : 500, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
