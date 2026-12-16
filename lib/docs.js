// Hujjat yaratish: DOCX, PPTX, XLSX, PDF — bitta umumiy tuzilmadan
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Footer, Header,
  PageNumber, Table, TableRow, TableCell, WidthType, BorderStyle, PageBreak, LevelFormat,
  ImageRun, ShadingType,
} from 'docx';
import ExcelJS from 'exceljs';
import { DEFAULT_DOC_SETTINGS } from './db.js';

const require = createRequire(import.meta.url);
// pptxgenjs CommonJS ko'rinishida yuklanadi: Vercel ES ko'rinishini to'g'ri yuklay olmaydi
const _pptx = require('pptxgenjs');
const PptxGenJS = _pptx.default || _pptx;

const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

const CM = 28.3465; // 1 sm = pt
const TWIP_CM = 567; // 1 sm = twip

function mergeSettings(base, over) {
  const s = { ...DEFAULT_DOC_SETTINGS, ...(base || {}), ...(over || {}) };
  s.margins_cm = { ...DEFAULT_DOC_SETTINGS.margins_cm, ...(base?.margins_cm || {}), ...(over?.margins_cm || {}) };
  s.font_size = clamp(Number(s.font_size) || 14, 6, 72);
  s.line_spacing = clamp(Number(s.line_spacing) || 1.5, 0.8, 3);
  s.first_line_indent_cm = clamp(Number(s.first_line_indent_cm ?? 1.25), 0, 5);
  for (const k of ['top', 'bottom', 'left', 'right']) s.margins_cm[k] = clamp(Number(s.margins_cm[k]) || 2, 0.5, 6);
  return s;
}

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

export function safeFilename(name, ext) {
  let base = String(name || 'hujjat').replace(/\.(docx|pptx|xlsx|pdf)$/i, '');
  base = base.replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'hujjat';
  return `${base}.${ext}`;
}

// "**qalin**" va "*kursiv*" belgilarini bo'laklarga ajratish
function parseInline(text) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g;
  let last = 0;
  const s = String(text ?? '');
  let m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    const t = m[0];
    if (t.startsWith('**')) out.push({ text: t.slice(2, -2), bold: true });
    else out.push({ text: t.slice(1, -1), italics: true });
    last = m.index + t.length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out.length ? out : [{ text: '' }];
}

function normalizeBlocks(spec) {
  const blocks = Array.isArray(spec.blocks) ? spec.blocks : [];
  return blocks.filter(Boolean).map((b) => ({ ...b, type: String(b.type || 'paragraph').toLowerCase() }));
}

// ---------------- DOCX ----------------
async function buildDocx(spec, settings, images) {
  const s = settings;
  const size = s.font_size * 2;
  const line = Math.round(240 * s.line_spacing);
  const align = s.align === 'left' ? AlignmentType.LEFT : s.align === 'center' ? AlignmentType.CENTER : AlignmentType.JUSTIFIED;
  const indent = Math.round(s.first_line_indent_cm * TWIP_CM);
  const children = [];

  const runs = (text, extra = {}) => parseInline(text).map((p) => new TextRun({ text: p.text, bold: p.bold || extra.bold, italics: p.italics || extra.italics, font: s.font, size: extra.size || size, color: '000000' }));

  if (spec.title) {
    if (s.title_page) {
      for (let i = 0; i < 8; i++) children.push(new Paragraph({ children: [] }));
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { line }, children: runs(spec.title, { bold: true, size: size + 8 }) }));
      if (spec.subtitle) children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { line, before: 240 }, children: runs(spec.subtitle, { size: size + 2 }) }));
      if (spec.author) children.push(new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { line, before: 1200 }, children: runs(spec.author) }));
      children.push(new Paragraph({ children: [new PageBreak()] }));
    } else {
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { line, after: 200 }, children: runs(spec.title, { bold: true, size: size + 4 }) }));
      if (spec.subtitle) children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { line, after: 200 }, children: runs(spec.subtitle, { italics: true }) }));
    }
  }

  let numberedId = 0;
  const numberingConfigs = [];
  let imgIdx = 0;

  for (const b of normalizeBlocks(spec)) {
    if (b.type === 'heading') {
      const level = clamp(Number(b.level) || 1, 1, 3);
      const hs = level === 1 ? size + 2 : level === 2 ? size : size;
      children.push(new Paragraph({
        heading: level === 1 ? HeadingLevel.HEADING_1 : level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3,
        alignment: level === 1 ? AlignmentType.CENTER : AlignmentType.LEFT,
        spacing: { line, before: 240, after: 120 },
        children: runs(b.text, { bold: true, size: hs }),
      }));
    } else if (b.type === 'bullets' || b.type === 'numbered') {
      const items = Array.isArray(b.items) ? b.items : [];
      if (b.type === 'numbered') {
        numberedId++;
        numberingConfigs.push({ reference: `num${numberedId}`, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } }, run: { font: s.font, size } } }] });
      }
      for (const it of items) {
        children.push(new Paragraph({
          alignment: align,
          spacing: { line },
          ...(b.type === 'numbered' ? { numbering: { reference: `num${numberedId}`, level: 0 } } : { bullet: { level: 0 } }),
          children: runs(it),
        }));
      }
    } else if (b.type === 'table') {
      const headers = Array.isArray(b.headers) ? b.headers : [];
      const rows = Array.isArray(b.rows) ? b.rows : [];
      const cols = Math.max(headers.length, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 1);
      const border = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
      const borders = { top: border, bottom: border, left: border, right: border };
      const mkRow = (cells, header) => new TableRow({
        tableHeader: header,
        children: Array.from({ length: cols }, (_, i) => new TableCell({
          borders,
          shading: header ? { type: ShadingType.CLEAR, color: 'auto', fill: 'D9E2F3' } : undefined,
          children: [new Paragraph({ alignment: header ? AlignmentType.CENTER : AlignmentType.LEFT, children: runs(cells?.[i] ?? '', { bold: header, size: Math.max(size - 4, 16) }) })],
        })),
      });
      const trs = [];
      if (headers.length) trs.push(mkRow(headers, true));
      for (const r of rows) trs.push(mkRow(Array.isArray(r) ? r : [r], false));
      if (b.caption) children.push(new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { before: 120 }, children: runs(b.caption, { italics: true }) }));
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: trs }));
      children.push(new Paragraph({ children: [] }));
    } else if (b.type === 'page_break') {
      children.push(new Paragraph({ children: [new PageBreak()] }));
    } else if (b.type === 'image') {
      const img = images?.[imgIdx++];
      if (img) {
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: img.type || 'jpg', data: img.data, transformation: { width: 420, height: 300 } })] }));
        if (b.text) children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: runs(b.text, { italics: true, size: size - 2 }) }));
      }
    } else if (b.type === 'quote') {
      children.push(new Paragraph({ alignment: align, spacing: { line }, indent: { left: 720 }, children: runs(b.text, { italics: true }) }));
    } else {
      const text = String(b.text ?? '');
      for (const para of text.split(/\n{2,}/)) {
        if (!para.trim()) continue;
        children.push(new Paragraph({ alignment: align, spacing: { line }, indent: { firstLine: indent }, children: runs(para.replace(/\n/g, ' ')) }));
      }
    }
  }

  const pnAlign = s.page_number_position === 'bottom-right' || s.page_number_position === 'top-right' ? AlignmentType.RIGHT : AlignmentType.CENTER;
  const pnPara = new Paragraph({ alignment: pnAlign, children: [new TextRun({ children: [PageNumber.CURRENT], font: s.font, size: size - 2 })] });
  const usePn = s.page_numbers !== false;
  const top = s.page_number_position === 'top-right';

  const doc = new Document({
    creator: spec.author || 'Agentim',
    title: spec.title || 'Hujjat',
    styles: { default: { document: { run: { font: s.font, size } } } },
    numbering: { config: numberingConfigs },
    sections: [{
      properties: {
        titlePage: Boolean(s.title_page && spec.title),
        page: { margin: { top: Math.round(s.margins_cm.top * TWIP_CM), bottom: Math.round(s.margins_cm.bottom * TWIP_CM), left: Math.round(s.margins_cm.left * TWIP_CM), right: Math.round(s.margins_cm.right * TWIP_CM) } },
      },
      headers: usePn && top ? { default: new Header({ children: [pnPara] }), first: new Header({ children: [] }) } : undefined,
      footers: usePn && !top ? { default: new Footer({ children: [pnPara] }), first: new Footer({ children: s.title_page ? [] : [pnPara] }) } : undefined,
      children,
    }],
  });
  return Packer.toBuffer(doc);
}

// ---------------- PDF ----------------
let pdfmakeInstance;
let esmPreloaded;
// Ba'zi hostinglar (Vercel) CommonJS ichidan ES modulni require() qilishga ruxsat bermaydi.
// pdfmake (CommonJS) chaqiradigan ES modullarni oldindan import() qilib, require keshiga qo'yamiz.
async function preloadEsmForPdf() {
  if (esmPreloaded) return esmPreloaded;
  esmPreloaded = (async () => {
    const pmRequire = createRequire(require.resolve('pdfmake'));
    for (const name of ['pdfkit', 'linebreak', '@noble/hashes/sha2.js', 'xmldoc']) {
      let file;
      try { file = pmRequire.resolve(name); } catch { continue; }
      if (require.cache[file]) continue;
      try { pmRequire(name); continue; } catch (e) {
        if (e.code !== 'ERR_REQUIRE_ESM' && !/ES Module/.test(e.message)) throw e;
      }
      const mod = await import(name); // ES ko'rinishi (masalan pdfkit.node.mjs)
      const exp = mod.default && Object.keys(mod).length === 1 ? mod.default : (mod.default ? Object.assign(mod.default, mod) : mod);
      const m = new Module(file);
      m.filename = file; m.loaded = true; m.exports = exp;
      require.cache[file] = m;
    }
  })().catch((e) => { esmPreloaded = null; throw e; });
  return esmPreloaded;
}

function getPdfMake() {
  if (!pdfmakeInstance) {
    const pdfmake = require('pdfmake');
    const dir = fileURLToPath(new URL('../fonts/', import.meta.url));
    pdfmake.addFonts({
      Serif: {
        normal: path.join(dir, 'DejaVuSerif.ttf'),
        bold: path.join(dir, 'DejaVuSerif-Bold.ttf'),
        italics: path.join(dir, 'DejaVuSerif-Italic.ttf'),
        bolditalics: path.join(dir, 'DejaVuSerif-BoldItalic.ttf'),
      },
      Sans: {
        normal: path.join(dir, 'DejaVuSans.ttf'),
        bold: path.join(dir, 'DejaVuSans-Bold.ttf'),
        italics: path.join(dir, 'DejaVuSans-Oblique.ttf'),
        bolditalics: path.join(dir, 'DejaVuSans-BoldOblique.ttf'),
      },
    });
    pdfmake.setUrlAccessPolicy(() => false);
    pdfmakeInstance = pdfmake;
  }
  return pdfmakeInstance;
}

function pdfFontFamily(font) {
  return /arial|calibri|helvetica|sans|verdana|tahoma|segoe|roboto|inter/i.test(font || '') ? 'Sans' : 'Serif';
}

async function buildPdf(spec, settings, images) {
  const s = settings;
  // DejaVu shrifti Times'dan biroz kengroq: o'lchamni ozgina moslaymiz
  const fs = s.font_size * 0.93;
  const lh = s.line_spacing * 0.9;
  const align = s.align === 'left' ? 'left' : s.align === 'center' ? 'center' : 'justify';
  const content = [];
  const t = (text) => parseInline(text).map((p) => ({ text: p.text, bold: p.bold, italics: p.italics }));

  if (spec.title) {
    if (s.title_page) {
      content.push({ text: t(spec.title), fontSize: fs + 6, bold: true, alignment: 'center', margin: [0, 220, 0, 12] });
      if (spec.subtitle) content.push({ text: t(spec.subtitle), fontSize: fs + 1, alignment: 'center' });
      if (spec.author) content.push({ text: t(spec.author), alignment: 'right', margin: [0, 120, 0, 0] });
      content.push({ text: '', pageBreak: 'after' });
    } else {
      content.push({ text: t(spec.title), fontSize: fs + 4, bold: true, alignment: 'center', margin: [0, 0, 0, 8] });
      if (spec.subtitle) content.push({ text: t(spec.subtitle), italics: true, alignment: 'center', margin: [0, 0, 0, 10] });
    }
  }
  let imgIdx = 0;
  for (const b of normalizeBlocks(spec)) {
    if (b.type === 'heading') {
      const level = clamp(Number(b.level) || 1, 1, 3);
      content.push({ text: t(b.text), bold: true, fontSize: level === 1 ? fs + 2 : fs, alignment: level === 1 ? 'center' : 'left', margin: [0, 10, 0, 6] });
    } else if (b.type === 'bullets') {
      content.push({ ul: (b.items || []).map((i) => ({ text: t(i), alignment: align })), margin: [10, 2, 0, 6] });
    } else if (b.type === 'numbered') {
      content.push({ ol: (b.items || []).map((i) => ({ text: t(i), alignment: align })), margin: [10, 2, 0, 6] });
    } else if (b.type === 'table') {
      const headers = Array.isArray(b.headers) ? b.headers : [];
      const rows = (Array.isArray(b.rows) ? b.rows : []).map((r) => (Array.isArray(r) ? r : [r]));
      const cols = Math.max(headers.length, ...rows.map((r) => r.length), 1);
      const body = [];
      const pad = (r) => Array.from({ length: cols }, (_, i) => String(r?.[i] ?? ''));
      if (headers.length) body.push(pad(headers).map((h) => ({ text: h, bold: true, fillColor: '#D9E2F3', alignment: 'center' })));
      for (const r of rows) body.push(pad(r).map((c) => ({ text: t(c) })));
      if (b.caption) content.push({ text: t(b.caption), italics: true, alignment: 'right', margin: [0, 6, 0, 2] });
      content.push({ table: { headerRows: headers.length ? 1 : 0, widths: Array(cols).fill('*'), body }, fontSize: Math.max(fs - 2, 8), lineHeight: 1.1, margin: [0, 4, 0, 10] });
    } else if (b.type === 'page_break') {
      content.push({ text: '', pageBreak: 'after' });
    } else if (b.type === 'image') {
      const img = images?.[imgIdx++];
      if (img) {
        content.push({ image: `data:image/${img.type === 'png' ? 'png' : 'jpeg'};base64,${img.data.toString('base64')}`, fit: [400, 300], alignment: 'center', margin: [0, 6, 0, 4] });
        if (b.text) content.push({ text: t(b.text), italics: true, alignment: 'center', fontSize: fs - 2 });
      }
    } else if (b.type === 'quote') {
      content.push({ text: t(b.text), italics: true, margin: [30, 4, 0, 6], alignment: align });
    } else {
      for (const para of String(b.text ?? '').split(/\n{2,}/)) {
        if (!para.trim()) continue;
        content.push({ text: t(para.replace(/\n/g, ' ')), alignment: align, leadingIndent: s.first_line_indent_cm * CM, margin: [0, 0, 0, 4] });
      }
    }
  }

  const usePn = s.page_numbers !== false;
  const pnAlign = s.page_number_position === 'bottom-right' || s.page_number_position === 'top-right' ? 'right' : 'center';
  const pageMargins = [s.margins_cm.left * CM, s.margins_cm.top * CM, s.margins_cm.right * CM, s.margins_cm.bottom * CM];
  const pnFn = (currentPage) => {
    if (s.title_page && spec.title && currentPage === 1) return null;
    return { text: String(currentPage), alignment: pnAlign, fontSize: fs - 2, margin: [pageMargins[0], 14, pageMargins[2], 0] };
  };
  const def = {
    pageSize: 'A4',
    pageMargins,
    info: { title: spec.title || 'Hujjat', author: spec.author || 'Agentim' },
    defaultStyle: { font: pdfFontFamily(s.font), fontSize: fs, lineHeight: lh },
    content,
  };
  if (usePn) {
    if (s.page_number_position === 'top-right') def.header = pnFn; else def.footer = pnFn;
  }
  await preloadEsmForPdf();
  const pdfmake = getPdfMake();
  return Buffer.from(await pdfmake.createPdf(def).getBuffer());
}

// ---------------- PPTX ----------------
const THEMES = {
  blue: { dark: '1F3A5F', accent: '2E86DE', light: 'EAF2FB', text: '1E293B' },
  green: { dark: '14532D', accent: '22A06B', light: 'E8F7EF', text: '1E293B' },
  purple: { dark: '3B1F5F', accent: '7C4DDB', light: 'F1EBFB', text: '1E293B' },
  red: { dark: '5F1F1F', accent: 'D9443B', light: 'FBECEB', text: '1E293B' },
  orange: { dark: '5A3412', accent: 'E8871E', light: 'FDF1E4', text: '1E293B' },
  dark: { dark: '0F172A', accent: '38BDF8', light: 'F1F5F9', text: '0F172A' },
};

function dedupeSlides(slides) {
  const seen = new Set();
  const out = [];
  for (const sl of slides) {
    if (!sl) continue;
    const key = JSON.stringify([String(sl.title || '').trim().toLowerCase(), (sl.bullets || []).map((x) => String(x).trim().toLowerCase())]);
    if (seen.has(key)) continue;
    seen.add(key);
    // bir slayd ichida takrorlangan punktlarni olib tashlash
    if (Array.isArray(sl.bullets)) {
      const bs = new Set();
      sl.bullets = sl.bullets.filter((x) => { const k = String(x).trim().toLowerCase(); if (!k || bs.has(k)) return false; bs.add(k); return true; });
    }
    out.push(sl);
  }
  return out;
}

async function buildPptx(spec, settings, images) {
  const theme = THEMES[String(spec.theme || 'blue').toLowerCase()] || THEMES.blue;
  const font = settings.font && settings.font !== 'Times New Roman' ? settings.font : 'Calibri';
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 dyuym
  pptx.title = spec.title || 'Taqdimot';
  pptx.author = spec.author || 'Agentim';
  const W = 13.333;
  const H = 7.5;
  const slides = dedupeSlides(Array.isArray(spec.slides) ? spec.slides : []);
  let imgIdx = 0;
  let num = 0;
  const total = slides.length + 1;

  // Titul slayd
  const ts = pptx.addSlide();
  ts.background = { color: theme.dark };
  ts.addShape(pptx.ShapeType.rect, { x: 0, y: H - 0.35, w: W, h: 0.35, fill: { color: theme.accent } });
  ts.addText(spec.title || 'Taqdimot', { x: 0.8, y: 2.2, w: W - 1.6, h: 1.6, fontFace: font, fontSize: 40, bold: true, color: 'FFFFFF', valign: 'middle' });
  if (spec.subtitle) ts.addText(spec.subtitle, { x: 0.8, y: 3.9, w: W - 1.6, h: 0.9, fontFace: font, fontSize: 20, color: 'DDE6F0' });
  if (spec.author) ts.addText(spec.author, { x: 0.8, y: 5.4, w: W - 1.6, h: 0.6, fontFace: font, fontSize: 16, color: 'DDE6F0' });

  for (const sl of slides) {
    num++;
    const s = pptx.addSlide();
    const layout = String(sl.layout || 'bullets').toLowerCase();
    if (layout === 'section') {
      s.background = { color: theme.accent };
      s.addText(sl.title || '', { x: 0.8, y: 2.6, w: W - 1.6, h: 1.5, fontFace: font, fontSize: 36, bold: true, color: 'FFFFFF' });
      if (sl.subtitle) s.addText(sl.subtitle, { x: 0.8, y: 4.1, w: W - 1.6, h: 0.8, fontFace: font, fontSize: 18, color: 'FFFFFF' });
    } else {
      s.background = { color: 'FFFFFF' };
      s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.22, h: H, fill: { color: theme.accent } });
      s.addText(sl.title || '', { x: 0.6, y: 0.35, w: W - 1.2, h: 0.95, fontFace: font, fontSize: 28, bold: true, color: theme.dark, valign: 'middle' });
      s.addShape(pptx.ShapeType.line, { x: 0.6, y: 1.3, w: 2.2, h: 0, line: { color: theme.accent, width: 3 } });
      const img = sl.image_prompt ? images?.[imgIdx++] : null;
      const bulletText = (arr) => (arr || []).map((b) => ({ text: String(b), options: { bullet: { indent: 18 }, paraSpaceAfter: 10 } }));
      if (layout === 'two_column') {
        s.addShape(pptx.ShapeType.roundRect, { x: 0.6, y: 1.6, w: 5.9, h: 5.1, fill: { color: theme.light }, rectRadius: 0.1, line: { color: theme.light } });
        s.addShape(pptx.ShapeType.roundRect, { x: 6.85, y: 1.6, w: 5.9, h: 5.1, fill: { color: theme.light }, rectRadius: 0.1, line: { color: theme.light } });
        if (sl.left_title) s.addText(sl.left_title, { x: 0.8, y: 1.7, w: 5.5, h: 0.6, fontFace: font, fontSize: 20, bold: true, color: theme.accent });
        if (sl.right_title) s.addText(sl.right_title, { x: 7.05, y: 1.7, w: 5.5, h: 0.6, fontFace: font, fontSize: 20, bold: true, color: theme.accent });
        s.addText(bulletText(sl.left), { x: 0.8, y: 2.35, w: 5.5, h: 4.2, fontFace: font, fontSize: 17, color: theme.text, valign: 'top' });
        s.addText(bulletText(sl.right), { x: 7.05, y: 2.35, w: 5.5, h: 4.2, fontFace: font, fontSize: 17, color: theme.text, valign: 'top' });
      } else if (layout === 'table' && sl.table) {
        const headers = sl.table.headers || [];
        const rows = sl.table.rows || [];
        const data = [];
        if (headers.length) data.push(headers.map((h) => ({ text: String(h), options: { bold: true, color: 'FFFFFF', fill: { color: theme.dark } } })));
        for (const r of rows) data.push((Array.isArray(r) ? r : [r]).map((c) => ({ text: String(c ?? '') })));
        s.addTable(data, { x: 0.6, y: 1.6, w: W - 1.2, fontFace: font, fontSize: 14, color: theme.text, border: { type: 'solid', color: 'CBD5E1', pt: 1 }, autoPage: false });
      } else if (layout === 'quote') {
        s.addText(`“${sl.quote || (sl.bullets || [])[0] || ''}”`, { x: 1.2, y: 2.0, w: W - 2.4, h: 3, fontFace: font, fontSize: 28, italic: true, color: theme.dark, align: 'center', valign: 'middle' });
        if (sl.author) s.addText(`— ${sl.author}`, { x: 1.2, y: 5.1, w: W - 2.4, h: 0.6, fontFace: font, fontSize: 18, color: theme.accent, align: 'center' });
      } else {
        const tw = img ? 7.2 : W - 1.2;
        const n = (sl.bullets || []).length;
        const fsz = n > 7 ? 15 : n > 5 ? 17 : 20;
        if (sl.text) s.addText(String(sl.text), { x: 0.6, y: 1.55, w: tw, h: 0.9, fontFace: font, fontSize: 16, color: '475569', valign: 'top' });
        s.addText(bulletText(sl.bullets), { x: 0.6, y: sl.text ? 2.45 : 1.6, w: tw, h: sl.text ? 4.6 : 5.4, fontFace: font, fontSize: fsz, color: theme.text, valign: 'top' });
        if (img) s.addImage({ data: `data:image/${img.type === 'png' ? 'png' : 'jpeg'};base64,${img.data.toString('base64')}`, x: 8.1, y: 1.6, w: 4.6, h: 4.6, sizing: { type: 'cover', w: 4.6, h: 4.6 } });
      }
      s.addText(`${num + 1} / ${total}`, { x: W - 1.6, y: H - 0.55, w: 1.2, h: 0.4, fontFace: font, fontSize: 11, color: '94A3B8', align: 'right' });
    }
    if (sl.notes) s.addNotes(String(sl.notes));
  }
  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.from(out);
}

// ---------------- XLSX ----------------
function toCell(v) {
  if (v == null) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  const s = String(v).trim();
  if (s.startsWith('=')) return { formula: s.slice(1) };
  if (/^-?\d+([.,]\d+)?$/.test(s) && !/^0\d/.test(s)) return Number(s.replace(',', '.'));
  return s;
}

async function buildXlsx(spec) {
  const wb = new ExcelJS.Workbook();
  wb.creator = spec.author || 'Agentim';
  const sheets = Array.isArray(spec.sheets) && spec.sheets.length ? spec.sheets : [{ name: 'Varaq1', headers: [], rows: [] }];
  const used = new Set();
  for (const sh of sheets) {
    let name = String(sh.name || 'Varaq').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Varaq';
    while (used.has(name)) name = `${name.slice(0, 28)}_${used.size}`;
    used.add(name);
    const ws = wb.addWorksheet(name);
    const headers = Array.isArray(sh.headers) ? sh.headers : [];
    const rows = (Array.isArray(sh.rows) ? sh.rows : []).map((r) => (Array.isArray(r) ? r : [r]));
    let startRow = 1;
    if (sh.title) {
      ws.getCell(1, 1).value = String(sh.title);
      ws.getCell(1, 1).font = { bold: true, size: 14 };
      startRow = 3;
    }
    if (headers.length) {
      const hr = ws.getRow(startRow);
      headers.forEach((h, i) => { hr.getCell(i + 1).value = String(h); });
      hr.eachCell((c) => {
        c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
        c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
      });
      hr.height = 22;
    }
    rows.forEach((r, ri) => {
      const row = ws.getRow(startRow + (headers.length ? 1 : 0) + ri);
      r.forEach((v, ci) => {
        const c = row.getCell(ci + 1);
        c.value = toCell(v);
        c.border = { top: { style: 'thin', color: { argb: 'FFCBD5E1' } }, left: { style: 'thin', color: { argb: 'FFCBD5E1' } }, bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } }, right: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
        if (ri % 2 === 1) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      });
    });
    const cols = Math.max(headers.length, ...rows.map((r) => r.length), 1);
    for (let i = 1; i <= cols; i++) {
      const lens = [headers[i - 1], ...rows.map((r) => r[i - 1])].map((x) => String(x ?? '').length);
      const w = Array.isArray(sh.column_widths) && sh.column_widths[i - 1] ? Number(sh.column_widths[i - 1]) : clamp(Math.max(...lens) + 3, 8, 60);
      ws.getColumn(i).width = w;
    }
    if (headers.length) {
      ws.views = [{ state: 'frozen', ySplit: startRow }];
      ws.autoFilter = { from: { row: startRow, column: 1 }, to: { row: startRow, column: cols } };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// Rasm kerak bo'lgan joylar soni (slayd yoki blok)
export function countImagePrompts(spec) {
  const fmt = String(spec.format || '').toLowerCase();
  if (fmt === 'pptx') return (spec.slides || []).filter((s) => s && s.image_prompt).map((s) => s.image_prompt);
  if (fmt === 'docx' || fmt === 'pdf') return normalizeBlocks(spec).filter((b) => b.type === 'image' && b.prompt).map((b) => b.prompt);
  return [];
}

export async function buildDocument(spec, baseSettings, images = []) {
  const format = String(spec.format || '').toLowerCase();
  if (!MIME[format]) throw new Error(`Noma'lum format: ${spec.format}`);
  const settings = mergeSettings(baseSettings, spec.settings);
  let buffer;
  if (format === 'docx') buffer = await buildDocx(spec, settings, images);
  else if (format === 'pdf') buffer = await buildPdf(spec, settings, images);
  else if (format === 'pptx') buffer = await buildPptx(spec, settings, images);
  else buffer = await buildXlsx(spec, settings);
  return { name: safeFilename(spec.filename || spec.title, format), mime: MIME[format], data: buffer };
}
