import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { toCsv, UTF8_BOM } from "@/lib/csv";
import { writeWorkbook, type SheetCell } from "@/lib/xlsx/write";
import type { ReportColumn, ReportTable } from "@/modules/ai-connect/reports/data";
import { REPORTS, reportLabel, type ReportRequest } from "@/modules/ai-connect/reports/spec";
import { drawPaintedText, measurePaintText, needsUnicodePaint } from "@/modules/labels/unicode/paint";
import { sanitizeLabelText } from "@/modules/labels/unicode/text";
import { isWinAnsiText } from "@/modules/labels/unicode/winansi";

const PAGE: [number, number] = [841.89, 595.28];
const MARGIN = 32;
const ROW = 14;
const SIZE = 7.5;
const GAP = 10;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.42, 0.42, 0.46);
const RULE = rgb(0.82, 0.82, 0.85);

/** One line that fits its column, shortened with "..." when it does not. */
function fitted(value: SheetCell, column: ReportColumn, width: number) {
  if (value === null || value === undefined) return "";
  let text = sanitizeLabelText(column.number && column.title.includes("Rs") ? Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2 }) : String(value));
  if (!isWinAnsiText(text) && !needsUnicodePaint(text)) text = text.replace(/[^\x20-\x7e]/g, "?");
  if (measurePaintText(text, SIZE) <= width) return text;
  const letters = [...new Intl.Segmenter().segment(text)].map((part) => part.segment);
  let low = 0;
  let high = letters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measurePaintText(`${letters.slice(0, middle).join("")}...`, SIZE) <= width) low = middle;
    else high = middle - 1;
  }
  return `${letters.slice(0, low).join("")}...`;
}

async function pdf(title: string, { columns, rows }: ReportTable) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(title);
  doc.setCreator("PostBus");
  const total = columns.reduce((sum, column) => sum + column.width, 0);
  const usable = PAGE[0] - MARGIN * 2;
  let left = MARGIN;
  const cells = columns.map((column) => {
    const width = (usable * column.width) / total;
    const cell = { column, x: left, width: width - GAP };
    left += width;
    return cell;
  });
  const top = PAGE[1] - MARGIN - 34;
  const perPage = Math.floor((top - MARGIN - ROW) / ROW);
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  for (let index = 0; index < pages; index += 1) {
    const page = doc.addPage(PAGE);
    page.drawText(title, { x: MARGIN, y: PAGE[1] - MARGIN - 8, size: 12, font: bold, color: INK });
    const note = `${rows.length.toLocaleString("en-IN")} rows   Page ${index + 1} of ${pages}`;
    page.drawText(note, { x: PAGE[0] - MARGIN - font.widthOfTextAtSize(note, SIZE), y: PAGE[1] - MARGIN - 8, size: SIZE, font, color: MUTED });
    for (const { column, x, width } of cells) {
      const from = column.number ? x + width - bold.widthOfTextAtSize(column.title, SIZE) : x;
      page.drawText(column.title, { x: from, y: top, size: SIZE, font: bold, color: INK });
    }
    page.drawLine({ start: { x: MARGIN, y: top - 5 }, end: { x: PAGE[0] - MARGIN, y: top - 5 }, thickness: 0.6, color: RULE });
    let y = top - ROW - 2;
    for (const row of rows.slice(index * perPage, (index + 1) * perPage)) {
      for (const [at, { column, x, width }] of cells.entries()) {
        const text = fitted(row[at], column, width);
        await drawPaintedText(doc, page, { text, x: column.number ? x + width : x, y, size: SIZE, font, color: INK, align: column.number ? "right" : "left" });
      }
      y -= ROW;
      // Drawing Indian scripts is slow and never pauses by itself: let other requests in after each row.
      await new Promise((resolve) => setImmediate(resolve));
    }
    // Adds this page's pictures of text now. Left to the end, they all go in at once without a pause.
    await doc.flush();
  }
  return doc.save();
}

/** The report as a finished file. */
export async function reportFile(request: ReportRequest, table: ReportTable): Promise<{ bytes: Uint8Array; name: string; type: string }> {
  const name = `${request.report}-${request.from}-to-${request.to}.${request.format}`;
  if (request.format === "pdf") return { bytes: await pdf(reportLabel(request), table), name, type: "application/pdf" };
  const rows = [table.columns.map((column) => column.title), ...table.rows];
  if (request.format === "csv") return { bytes: new TextEncoder().encode(UTF8_BOM + toCsv(rows)), name, type: "text/csv; charset=utf-8" };
  return {
    bytes: await writeWorkbook([{ name: REPORTS[request.report].label, rows, widths: table.columns.map((column) => Math.max(12, column.width * 1.5)), freezeHeader: true }]),
    name,
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
}
