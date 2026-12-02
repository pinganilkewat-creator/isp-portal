/**
 * Minimal PDF 1.4 writer for plain reports: A4 pages, Helvetica / Helvetica-Bold text, lines, filled boxes and
 * simple tables, with page breaks. Text is limited to Latin-1 (Nepali script is replaced with "?"), which is
 * fine for figures, names written in English letters and dates.
 */

const A4 = { w: 595.28, h: 841.89 };
const MARGIN = 48;

/** Approximate Helvetica widths (per 1000 em) for layout; good enough for right-aligning numbers. */
const NARROW = new Set('iljtfrI!.,:;|\'`()[] ');
const WIDE = new Set('mwMW@%');
const charW = (ch: string, bold: boolean) => (NARROW.has(ch) ? 278 : WIDE.has(ch) ? 833 : /[0-9]/.test(ch) ? 556 : /[A-Z]/.test(ch) ? 667 : 556) * (bold ? 1.05 : 1);
export const textWidth = (s: string, size: number, bold = false) => ([...s].reduce((w, ch) => w + charW(ch, bold), 0) * size) / 1000;

const latin1 = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x20-\xff]/g, '?');
const pdfStr = (s: string) => `(${latin1(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')})`;

export class SimplePdf {
  private pages: string[][] = [];
  private ops: string[] = [];
  y = 0;

  constructor() {
    this.newPage();
  }

  get width() {
    return A4.w - 2 * MARGIN;
  }

  newPage() {
    this.ops = [];
    this.pages.push(this.ops);
    this.y = A4.h - MARGIN;
  }

  /** Starts a new page when fewer than `needed` points are left. */
  ensure(needed: number) {
    if (this.y - needed < MARGIN) this.newPage();
  }

  text(s: string, opts: { x?: number; size?: number; bold?: boolean; color?: [number, number, number]; align?: 'left' | 'right'; width?: number } = {}) {
    const size = opts.size ?? 10;
    const x0 = MARGIN + (opts.x ?? 0);
    const x = opts.align === 'right' ? x0 + (opts.width ?? 0) - textWidth(s, size, opts.bold) : x0;
    const [r, g, b] = opts.color ?? [0.1, 0.12, 0.16];
    this.ops.push(`BT ${r} ${g} ${b} rg /${opts.bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${this.y.toFixed(2)} Td ${pdfStr(s)} Tj ET`);
  }

  /** Writes a paragraph, wrapping words to the page width. */
  paragraph(s: string, size = 10, color?: [number, number, number]) {
    const words = s.split(/\s+/);
    let line = '';
    const flush = () => { this.ensure(size + 4); this.text(line, { size, color }); this.y -= size + 4; line = ''; };
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (textWidth(next, size) > this.width && line) { flush(); line = w; } else line = next;
    }
    if (line) flush();
  }

  line(y = this.y, color: [number, number, number] = [0.85, 0.87, 0.9]) {
    this.ops.push(`${color.join(' ')} RG 0.7 w ${MARGIN} ${y.toFixed(2)} m ${(MARGIN + this.width).toFixed(2)} ${y.toFixed(2)} l S`);
  }

  box(x: number, y: number, w: number, h: number, fill: [number, number, number]) {
    this.ops.push(`${fill.join(' ')} rg ${(MARGIN + x).toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }

  gap(points: number) {
    this.y -= points;
  }

  heading(s: string) {
    this.ensure(40);
    this.gap(8);
    this.text(s, { size: 13, bold: true });
    this.gap(8);
    this.line(this.y);
    this.gap(14);
  }

  /** A table: first column left-aligned, others right-aligned (numbers). */
  table(headers: string[], rows: string[][], widths?: number[]) {
    const w = widths ?? headers.map((_, i) => (i === 0 ? this.width * 0.4 : (this.width * 0.6) / (headers.length - 1)));
    const draw = (cells: string[], bold: boolean) => {
      let x = 0;
      cells.forEach((c, i) => {
        const cell = textWidth(c, 9, bold) > w[i] - 6 ? `${c.slice(0, Math.max(1, Math.floor(((w[i] - 6) / textWidth(c, 9, bold)) * c.length) - 1))}…` : c;
        this.text(cell, { x: x + (i === 0 ? 0 : 0), size: 9, bold, align: i === 0 ? 'left' : 'right', width: w[i] - 4 });
        x += w[i];
      });
    };
    this.ensure(30);
    this.box(0, this.y - 5, this.width, 17, [0.94, 0.95, 0.97]);
    draw(headers, true);
    this.gap(18);
    for (const r of rows) {
      if (this.y - 16 < MARGIN) {
        this.newPage();
        this.box(0, this.y - 5, this.width, 17, [0.94, 0.95, 0.97]);
        draw(headers, true);
        this.gap(18);
      }
      draw(r, false);
      this.gap(4);
      this.line(this.y, [0.93, 0.94, 0.96]);
      this.gap(11);
    }
    this.gap(6);
  }

  /** Serialises to PDF bytes, with "page x of n" footers. */
  toBuffer(footer = ''): Buffer {
    const n = this.pages.length;
    const objects: string[] = [];
    const add = (body: string) => { objects.push(body); return objects.length; };
    const catalog = add('');
    const pagesObj = add('');
    const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    this.pages.forEach((ops, i) => {
      const foot = `BT 0.45 0.48 0.55 rg /F1 8 Tf ${MARGIN} 28 Td ${pdfStr(`${footer}${footer ? '  ·  ' : ''}Page ${i + 1} of ${n}`)} Tj ET`;
      const stream = [...ops, foot].join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${content} 0 R >>`));
    });
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${n} >>`;
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets: number[] = [];
    objects.forEach((o, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
