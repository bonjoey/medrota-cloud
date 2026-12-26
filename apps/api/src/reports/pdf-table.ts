import { join } from 'path';
import PDFDocument from 'pdfkit';

// Helvetica ที่มากับ pdfkit ไม่มีอักษรไทย จึงฝัง Sarabun (OFL)
const FONT_DIR = join(process.cwd(), 'assets', 'fonts');
const LINE = '#9CA3AF';

export interface PdfColumn {
  label: string;
  /** บรรทัดที่สองของหัวตาราง เช่น ชื่อวัน */
  sub?: string;
  width: number;
  align?: 'left' | 'center' | 'right';
  shaded?: boolean;
  /** สีตัวอักษรในแถวข้อมูล */
  color?: string;
}

/** รายงาน A4 แนวนอนที่มีตารางเส้นตาราง ขึ้นหัวตารางใหม่ทุกหน้า */
export class PdfReport {
  readonly doc = new PDFDocument({ layout: 'landscape', size: 'A4', margin: 24, bufferPages: true });
  private readonly chunks: Buffer[] = [];
  private y = 24;

  constructor() {
    this.doc.registerFont('regular', join(FONT_DIR, 'Sarabun-Regular.ttf'));
    this.doc.registerFont('bold', join(FONT_DIR, 'Sarabun-Bold.ttf'));
    this.doc.on('data', (c) => this.chunks.push(c));
  }

  get width() {
    return this.doc.page.width - 48;
  }

  private get bottom() {
    return this.doc.page.height - 36;
  }

  private ensure(height: number) {
    if (this.y + height <= this.bottom) return false;
    this.doc.addPage();
    this.y = 24;
    return true;
  }

  line(text: string, { size = 11, bold = false, align = 'center' as 'left' | 'center', gap = 3 } = {}) {
    this.ensure(size + gap);
    this.doc.font(bold ? 'bold' : 'regular').fontSize(size).fillColor('#111827');
    this.doc.text(text, 24, this.y, { width: this.width, align });
    this.y = this.doc.y + gap;
  }

  table(columns: PdfColumn[], rows: string[][], footer: string[][] = [], size = 7) {
    const header = () => {
      this.row(columns, columns.map((c) => c.label), size, true, '#E9F7F9');
      if (columns.some((c) => c.sub)) this.row(columns, columns.map((c) => c.sub ?? ''), size, true, '#E9F7F9');
    };
    this.ensure(48);
    header();
    for (const [i, cells] of [...rows, ...footer].entries()) {
      if (this.ensure(size * 2)) header();
      this.row(columns, cells, size, i >= rows.length, i >= rows.length ? '#F4F5F9' : undefined);
    }
    this.y += 6;
  }

  private row(columns: PdfColumn[], cells: string[], size: number, bold: boolean, fill?: string) {
    const height = size * 2;
    let x = 24;
    columns.forEach((c, i) => {
      const background = fill ?? (c.shaded ? '#F3F4F6' : undefined);
      if (background) this.doc.rect(x, this.y, c.width, height).fill(background);
      this.doc.lineWidth(0.4).strokeColor(LINE).rect(x, this.y, c.width, height).stroke();
      const cell = cells[i] ?? '';
      const font = this.doc.font(bold || c.color ? 'bold' : 'regular').fillColor((!fill && c.color) || '#111827');
      const inner = c.width - 3;
      let text = cell;
      // ย่อตัวอักษรก่อน แล้วค่อยตัดท้าย เพื่อไม่ให้ชื่อยาวล้นไปทับช่องถัดไป
      let fontSize = size;
      while (fontSize > size - 1.5 && font.fontSize(fontSize).widthOfString(text) > inner) fontSize -= 0.5;
      while (text.length > 1 && font.fontSize(fontSize).widthOfString(text) > inner) text = `${text.replace(/…$/, '').slice(0, -1)}…`;
      font.fontSize(fontSize).text(text, x + 1.5, this.y + (height - fontSize * 1.3) / 2, {
        width: inner,
        align: c.align ?? 'center',
        lineBreak: false,
      });
      x += c.width;
    });
    this.y += height;
  }

  signatures(signers: Array<{ name?: string; title?: string; position: string }>) {
    this.ensure(80);
    const w = this.width / signers.length;
    this.doc.font('regular').fontSize(8).fillColor('#111827');
    signers.forEach((s, i) => {
      const lines = [
        'ลงชื่อ ................................................',
        `(${s.name ?? '................................................'})`,
        ...(s.title ? [s.title] : []),
        s.position,
      ];
      lines.forEach((text, n) => {
        // ตำแหน่งยาวให้ย่อตัวอักษร ไม่ให้ล้นไปช่องข้าง ๆ
        let size = 8;
        while (size > 6 && this.doc.fontSize(size).widthOfString(text) > w - 8) size -= 0.5;
        this.doc.fontSize(size).text(text, 24 + i * w, this.y + 18 + n * 14, { width: w, align: 'center', lineBreak: false });
      });
    });
    this.y += 80;
  }

  async finish(): Promise<Buffer> {
    const { count } = this.doc.bufferedPageRange();
    for (let i = 0; i < count; i += 1) {
      this.doc.switchToPage(i);
      // เลขหน้าอยู่ในขอบล่าง ต้องปิด margin ก่อน ไม่เช่นนั้น pdfkit จะเพิ่มหน้าเปล่า
      this.doc.page.margins.bottom = 0;
      this.doc.font('regular').fontSize(7).fillColor('#6B7280');
      this.doc.text(`หน้า ${i + 1}/${count}`, 24, this.doc.page.height - 22, { width: this.width, align: 'right', lineBreak: false });
    }
    const done = new Promise<void>((resolve, reject) => {
      this.doc.on('end', resolve);
      this.doc.on('error', reject);
    });
    this.doc.end();
    await done;
    return Buffer.concat(this.chunks);
  }
}
