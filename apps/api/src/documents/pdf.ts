import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';

/**
 * Server-side PDF rendering for Lumio HMS documents (prescriptions, reports, invoices, receipts,
 * discharge summaries). One layout for every document: hospital identity, document title and
 * number, patient identifiers, body blocks, signature/verification lines, and a footer with the
 * document id and page numbers. Pure JavaScript (pdfkit), so the server needs no browser.
 *
 * Fonts: Noto Sans (SIL Open Font License) in three subsets: Latin, Latin Extended (₹) and Tamil.
 * Each run of text uses the first font that has its characters.
 */

export interface DocHospital {
  name: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  registrationNumber?: string | null;
  footer?: string | null;
}

export type Align = 'left' | 'right' | 'center';
export type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'para'; text: string; muted?: boolean; bold?: boolean }
  | { kind: 'kv'; items: Array<[string, string]> }
  | { kind: 'table'; columns: Array<{ label: string; width: number; align?: Align }>; rows: string[][]; boldRows?: number[] }
  | { kind: 'notice'; text: string; tone: 'warning' | 'critical' | 'info' };

export interface DocSpec {
  hospital: DocHospital;
  /** e.g. "Prescription", "Laboratory report". */
  title: string;
  /** Readable number (RX-..., LR-..., INV-...). */
  number: string;
  /** Shown under the number, e.g. "Final", "Corrected — version 2". */
  status: string;
  meta: Array<[string, string]>;
  patient: Array<[string, string]>;
  blocks: Block[];
  /** Verification / signature lines, e.g. ["Verified by", "Dr R. Iyer, 12 Dec 2026 10:40"]. */
  signatures?: Array<[string, string]>;
  /** Stored document id, printed in the footer so a paper copy can be traced. */
  documentId: string;
  generatedAt: Date;
  timeZone: string;
}

const COLORS = { primary: '#087F68', navy: '#172B3A', text: '#18252E', muted: '#687782', line: '#E3E9EC', band: '#F5F7F8', warning: '#D99A27', critical: '#D64545' };
const MARGIN = 42;
const FOOTER_H = 34;
/** Label column of key–value lines and signatures. */
const LABEL_W = 130;

const req = createRequire(__filename);
const FONT_FILES = {
  regular: ['@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff', '@fontsource/noto-sans/files/noto-sans-latin-ext-400-normal.woff', '@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-400-normal.woff'],
  bold: ['@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff', '@fontsource/noto-sans/files/noto-sans-latin-ext-700-normal.woff', '@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-700-normal.woff'],
} as const;
type Weight = keyof typeof FONT_FILES;

interface FontSet { names: string[]; has: Array<(cp: number) => boolean> }
let fontCache: Record<Weight, { paths: string[]; has: Array<(cp: number) => boolean> }> | null = null;

function fonts() {
  if (!fontCache) {
    const fontkit = createRequire(req.resolve('pdfkit'))('fontkit') as { openSync(p: string): { hasGlyphForCodePoint(cp: number): boolean } };
    const load = (w: Weight) => {
      const paths = FONT_FILES[w].map((f) => req.resolve(f));
      return { paths, has: paths.map((p) => { const f = fontkit.openSync(p); return (cp: number) => f.hasGlyphForCodePoint(cp); }) };
    };
    fontCache = { regular: load('regular'), bold: load('bold') };
  }
  return fontCache;
}

/** Splits text into runs, each with the index of the first font that can draw it. */
export function fontRuns(text: string, has: Array<(cp: number) => boolean>): Array<{ font: number; text: string }> {
  const runs: Array<{ font: number; text: string }> = [];
  let prev = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    // Spaces, joiners and combining marks stay with the run they belong to.
    const neutral = cp === 0x20 || cp === 0x200c || cp === 0x200d || (cp >= 0x0300 && cp <= 0x036f);
    let f = neutral ? prev : has.findIndex((h) => h(cp));
    if (f < 0) f = 0;
    const last = runs[runs.length - 1];
    if (last && last.font === f) last.text += ch;
    else runs.push({ font: f, text: ch });
    prev = f;
  }
  return runs;
}

/** Characters PDF text cannot carry safely (control characters) are dropped. */
const clean = (s: string) => [...s].filter((c) => c.charCodeAt(0) >= 0x20 || c === '\n').join('');

export async function renderPdf(spec: DocSpec): Promise<Buffer> {
  const f = fonts();
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN, bottom: MARGIN + FOOTER_H, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: `${spec.title} ${spec.number}`, Author: spec.hospital.name, Creator: 'Lumio HMS', Producer: 'Lumio HMS', CreationDate: spec.generatedAt },
    compress: true,
  });
  const fontNames: Record<Weight, FontSet> = { regular: { names: [], has: f.regular.has }, bold: { names: [], has: f.bold.has } };
  (['regular', 'bold'] as const).forEach((w) =>
    f[w].paths.forEach((p, i) => {
      const name = `${w}-${i}`;
      doc.registerFont(name, p);
      fontNames[w].names.push(name);
    }),
  );
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - FOOTER_H;

  /** Writes text at (x, y) within `w`, switching fonts per run. Returns the height used. */
  const write = (text: string, x: number, y: number, w: number, o: { size?: number; weight?: Weight; color?: string; align?: Align } = {}) => {
    const set = fontNames[o.weight ?? 'regular'];
    const runs = fontRuns(clean(text || ''), set.has);
    if (!runs.length) return 0;
    doc.fontSize(o.size ?? 9.5).fillColor(o.color ?? COLORS.text);
    const h = measure(text, w, o);
    doc.x = x;
    doc.y = y;
    // pdfkit mis-places right/centre-aligned text that changes font mid-line (e.g. the ₹ sign comes from
    // another font): when it fits on one line, place each run ourselves.
    if ((o.align === 'right' || o.align === 'center') && runs.length > 1) {
      const widths = runs.map((r) => doc.font(set.names[r.font]!).widthOfString(r.text));
      const total = widths.reduce((a, b) => a + b, 0);
      if (total <= w) {
        let cx = x + (o.align === 'right' ? w - total : (w - total) / 2);
        runs.forEach((r, i) => {
          doc.font(set.names[r.font]!).text(r.text, cx, y, { lineBreak: false });
          cx += widths[i]!;
        });
        doc.x = x;
        doc.y = y + h;
        return h;
      }
    }
    runs.forEach((r, i) => {
      doc.font(set.names[r.font]!);
      const last = i === runs.length - 1;
      if (i === 0) doc.text(r.text, x, y, { width: w, align: o.align ?? 'left', continued: !last, lineGap: 1.5 });
      else doc.text(r.text, { width: w, align: o.align ?? 'left', continued: !last, lineGap: 1.5 });
    });
    return h;
  };
  /** Height of `text` in width `w` (measured with the font most of the text uses). */
  const measure = (text: string, w: number, o: { size?: number; weight?: Weight } = {}) => {
    const set = fontNames[o.weight ?? 'regular'];
    const runs = fontRuns(clean(text || ''), set.has);
    if (!runs.length) return 0;
    const main = runs.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    doc.font(set.names[main.font]!).fontSize(o.size ?? 9.5);
    return doc.heightOfString(clean(text), { width: w, lineGap: 1.5 });
  };
  const ensure = (h: number) => {
    if (doc.y + h > bottom()) {
      doc.addPage();
      doc.y = MARGIN;
      return true;
    }
    return false;
  };

  // ── Header ──
  const h = spec.hospital;
  let y = MARGIN;
  const leftW = width * 0.6;
  y += write(h.name, MARGIN, y, leftW, { size: 15, weight: 'bold', color: COLORS.navy });
  const contact = [h.address, h.phone, h.email].filter(Boolean).join(' · ');
  if (contact) y += write(contact, MARGIN, y + 2, leftW, { size: 8, color: COLORS.muted }) + 2;
  if (h.registrationNumber) y += write(`Registration no. ${h.registrationNumber}`, MARGIN, y + 1, leftW, { size: 8, color: COLORS.muted }) + 1;
  let ry = MARGIN;
  const rx = MARGIN + leftW + 10;
  const rw = width - leftW - 10;
  ry += write(spec.title.toUpperCase(), rx, ry, rw, { size: 10, weight: 'bold', color: COLORS.primary, align: 'right' });
  ry += write(spec.number, rx, ry + 1, rw, { size: 10, weight: 'bold', align: 'right' }) + 1;
  ry += write(spec.status, rx, ry + 1, rw, { size: 8, color: COLORS.muted, align: 'right' }) + 1;
  for (const [k, v] of spec.meta) ry += write(`${k}: ${v}`, rx, ry + 1, rw, { size: 8, align: 'right' }) + 1;
  y = Math.max(y, ry) + 8;
  doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(1.5).strokeColor(COLORS.primary).stroke();
  y += 8;

  // ── Patient band ──
  const cols = 3;
  const cw = width / cols;
  const rowsN = Math.ceil(spec.patient.length / cols);
  // Each row is as tall as its tallest value, so long names wrap without overlapping the next row.
  const rowH = Array.from({ length: rowsN }, (_, r) =>
    10 + Math.max(...spec.patient.slice(r * cols, r * cols + cols).map(([, v]) => measure(v || '—', cw - 12, { size: 9, weight: 'bold' }))) + 6,
  );
  const bandH = rowH.reduce((a, b) => a + b, 0) + 8;
  doc.rect(MARGIN, y, width, bandH).fill(COLORS.band);
  spec.patient.forEach(([k, v], i) => {
    const r = Math.floor(i / cols);
    const cx = MARGIN + 8 + (i % cols) * cw;
    const cy = y + 6 + rowH.slice(0, r).reduce((a, b) => a + b, 0);
    write(k.toUpperCase(), cx, cy, cw - 12, { size: 6.5, color: COLORS.muted });
    write(v || '—', cx, cy + 9, cw - 12, { size: 9, weight: 'bold' });
  });
  doc.y = y + bandH + 10;

  // ── Body ──
  for (const b of spec.blocks) {
    if (b.kind === 'heading') {
      ensure(40);
      doc.y += 4;
      const hh = write(b.text, MARGIN, doc.y, width, { size: 10.5, weight: 'bold', color: COLORS.navy });
      doc.y += 2;
      doc.moveTo(MARGIN, doc.y).lineTo(MARGIN + width, doc.y).lineWidth(0.5).strokeColor(COLORS.line).stroke();
      doc.y += 4;
      void hh;
    } else if (b.kind === 'para') {
      const ph = measure(b.text, width, { weight: b.bold ? 'bold' : 'regular' });
      ensure(Math.min(ph, 60));
      const y0 = doc.y;
      write(b.text, MARGIN, y0, width, { color: b.muted ? COLORS.muted : COLORS.text, weight: b.bold ? 'bold' : 'regular' });
      doc.y = Math.max(doc.y, y0 + ph) + 4;
    } else if (b.kind === 'notice') {
      const nh = measure(b.text, width - 16, { size: 8.5 }) + 10;
      ensure(nh);
      const y0 = doc.y;
      const c = b.tone === 'critical' ? COLORS.critical : b.tone === 'warning' ? COLORS.warning : COLORS.primary;
      doc.rect(MARGIN, y0, 3, nh).fill(c);
      doc.rect(MARGIN + 3, y0, width - 3, nh).fillOpacity(0.08).fill(c).fillOpacity(1);
      write(b.text, MARGIN + 10, y0 + 5, width - 16, { size: 8.5 });
      doc.y = y0 + nh + 6;
    } else if (b.kind === 'kv') {
      const labelW = LABEL_W;
      for (const [k, v] of b.items) {
        const vh = Math.max(measure(v || '—', width - labelW), 12);
        ensure(vh);
        const y0 = doc.y;
        write(k, MARGIN, y0, labelW - 8, { size: 8.5, color: COLORS.muted });
        write(v || '—', MARGIN + labelW, y0, width - labelW);
        doc.y = y0 + vh + 3;
      }
      doc.y += 2;
    } else {
      const total = b.columns.reduce((a, c) => a + c.width, 0);
      const widths = b.columns.map((c) => (c.width / total) * width);
      const pad = 4;
      const drawHeader = () => {
        const y0 = doc.y;
        const hh = Math.max(...b.columns.map((c, i) => measure(c.label, widths[i]! - pad * 2, { size: 7.5, weight: 'bold' }))) + 6;
        doc.rect(MARGIN, y0, width, hh).fill(COLORS.band);
        let x = MARGIN;
        b.columns.forEach((c, i) => {
          write(c.label, x + pad, y0 + 3, widths[i]! - pad * 2, { size: 7.5, weight: 'bold', color: COLORS.muted, align: c.align });
          x += widths[i]!;
        });
        doc.y = y0 + hh;
      };
      ensure(40);
      drawHeader();
      b.rows.forEach((row, ri) => {
        const weight: Weight = b.boldRows?.includes(ri) ? 'bold' : 'regular';
        const rh = Math.max(...row.map((cell, i) => measure(cell ?? '', widths[i]! - pad * 2, { size: 8.5, weight }))) + 6;
        if (ensure(rh)) drawHeader();
        const y0 = doc.y;
        let x = MARGIN;
        row.forEach((cell, i) => {
          write(cell ?? '', x + pad, y0 + 3, widths[i]! - pad * 2, { size: 8.5, weight, align: b.columns[i]?.align });
          x += widths[i]!;
        });
        doc.y = y0 + rh;
        doc.moveTo(MARGIN, doc.y).lineTo(MARGIN + width, doc.y).lineWidth(0.4).strokeColor(COLORS.line).stroke();
      });
      doc.y += 8;
    }
  }

  // ── Signatures ──
  if (spec.signatures?.length) {
    ensure(20 + spec.signatures.length * 14);
    doc.y += 6;
    for (const [k, v] of spec.signatures) {
      const y0 = doc.y;
      write(k, MARGIN, y0, LABEL_W - 8, { size: 8.5, color: COLORS.muted });
      const vh = write(v, MARGIN + LABEL_W, y0, width - LABEL_W, { size: 9, weight: 'bold' });
      doc.y = y0 + Math.max(vh, 12) + 2;
    }
  }

  // ── Footer on every page ──
  const range = doc.bufferedPageRange();
  const stamp = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: spec.timeZone }).format(spec.generatedAt);
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const fy = doc.page.height - MARGIN - FOOTER_H + 10;
    doc.moveTo(MARGIN, fy).lineTo(MARGIN + width, fy).lineWidth(0.5).strokeColor(COLORS.line).stroke();
    // Writing inside the bottom margin: lift the margin so pdfkit does not start a new page.
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    if (h.footer) write(h.footer, MARGIN, fy + 3, width, { size: 7, color: COLORS.muted });
    write(`Generated by Lumio HMS on ${stamp} · Document ${spec.documentId} · Page ${i - range.start + 1} of ${range.count}`, MARGIN, fy + (h.footer ? 13 : 4), width, { size: 7, color: COLORS.muted });
    doc.page.margins.bottom = saved;
  }
  doc.end();
  return done;
}
