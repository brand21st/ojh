import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { drawPaintedText, needsUnicodePaint, wrapPaintText } from "@/modules/labels/unicode/paint";
import { sanitizeLabelText } from "@/modules/labels/unicode/text";
import { isWinAnsiText } from "@/modules/labels/unicode/winansi";
import { ARTICLE_DETAILS_HEADERS } from "@/modules/india-post/article-details-sheet";
import { manifestExportRows, type ManifestExportSender } from "@/modules/manifests/export";
import type { ManifestDetail, ManifestSender } from "@/modules/manifests/service";
import type { SheetCell } from "@/lib/xlsx/write";

const PAGE: [number, number] = [595.28, 841.89];
const MARGIN = 36;
const ROW_H = 11;
const BODY = 7;
const FIELDS_PER_ROW = 3;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.42, 0.42, 0.46);
const RULE = rgb(0.82, 0.82, 0.85);

/** Articles that fit on page 1 (taller header) and on follow-on pages. */
export const MANIFEST_PDF_ROWS = { first: 3, rest: 3 };

function cell(value: string | number | null | undefined, width: number) {
  let value_ = sanitizeLabelText(String(value ?? ""));
  if (!value_) return "";
  if (!isWinAnsiText(value_) && !needsUnicodePaint(value_)) value_ = value_.replace(/[^\x20-\x7e]/g, "?");
  const lines = wrapPaintText(value_, width - 4, BODY);
  return lines.length > 1 ? `${lines[0]}…` : lines[0] ?? "";
}

function sheetValue(value: SheetCell) {
  if (value == null || value === "") return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

function asExportSender(sender: ManifestSender): ManifestExportSender {
  return {
    name: sender.name ?? "",
    company: sender.company ?? "",
    line1: sender.line1 ?? "",
    line2: sender.line2,
    city: sender.city,
    state: sender.state,
    pincode: sender.pincode,
    phone: sender.phone,
  };
}

/**
 * Row counts per page. The last page also holds totals and the signature block,
 * so it keeps `footerRows` free (adding a page when needed).
 */
export function paginateManifestRows(lines: number, footerRows: number) {
  const pages: number[] = [];
  let left = lines;
  for (;;) {
    const capacity = pages.length === 0 ? MANIFEST_PDF_ROWS.first : MANIFEST_PDF_ROWS.rest;
    if (left <= capacity - footerRows) {
      pages.push(left);
      return pages;
    }
    const take = left <= capacity ? left - 1 : capacity;
    pages.push(take);
    left -= take;
  }
}

function footerRowsFor() {
  return 1;
}

async function text(
  doc: PDFDocument,
  page: PDFPage,
  font: PDFFont,
  value: string,
  x: number,
  y: number,
  size = BODY,
  options: { bold?: PDFFont; color?: typeof INK; align?: "right" } = {}
) {
  await drawPaintedText(doc, page, {
    text: value,
    x,
    y,
    size,
    font: options.bold ?? font,
    bold: Boolean(options.bold),
    color: options.color ?? INK,
    align: options.align,
  });
}

/** Paginated A4 sheet of the same 49 ArticleDetails columns as the handover Excel. */
export async function renderManifestPdf(manifest: ManifestDetail, sender: ManifestSender) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = PAGE[0] - MARGIN * 2;
  const fieldWidth = width / FIELDS_PER_ROW;
  const rows = manifestExportRows(manifest, asExportSender(sender));
  const pages = paginateManifestRows(rows.length, footerRowsFor());
  const totalPages = pages.length;
  const draft = manifest.status === "DRAFT";
  const office = [manifest.officeName, manifest.officeId ? `Office ID ${manifest.officeId}` : null]
    .filter(Boolean)
    .join(" · ") || "India Post office not set";
  doc.setTitle(`${manifest.number ?? "Draft manifest"} ${manifest.date}`);
  doc.setCreator("PostBus");

  let index = 0;
  for (let pageNo = 1; pageNo <= totalPages; pageNo += 1) {
    const page = doc.addPage(PAGE);
    let y = PAGE[1] - MARGIN;

    if (draft) {
      page.drawText("DRAFT", { x: 150, y: 380, size: 120, font: bold, color: rgb(0.93, 0.93, 0.95), opacity: 0.8 });
    }

    if (pageNo === 1) {
      await text(doc, page, font, "India Post ArticleDetails", MARGIN, y - 14, 16, { bold });
      await text(doc, page, font, manifest.number ?? "DRAFT — not closed", PAGE[0] - MARGIN, y - 14, 12, {
        bold,
        align: "right",
      });
      y -= 34;
      const meta: Array<[string, string]> = [
        ["Sender", sender.name],
        ["Customer ID", sender.customerId ?? "—"],
        ["Booking office", office],
        ["Manifest date", manifest.date],
        ["Columns", String(ARTICLE_DETAILS_HEADERS.length)],
      ];
      for (const [label, value] of meta) {
        await text(doc, page, font, label, MARGIN, y, 9, { color: MUTED });
        await text(doc, page, font, cell(value, width - 90), MARGIN + 90, y, 9);
        y -= 13;
      }
      y -= 6;
    } else {
      await text(doc, page, font, `${manifest.number ?? "DRAFT"} · ${manifest.date} · ${office}`, MARGIN, y - 10, 9, {
        color: MUTED,
      });
      y -= 22;
    }

    const slice = rows.slice(index, index + pages[pageNo - 1]!);
    for (const row of slice) {
      index += 1;
      const barcode = sheetValue(row[ARTICLE_DETAILS_HEADERS.indexOf("BARCODE NO")]);
      await text(doc, page, font, `Article ${index} · ${barcode || "no barcode"}`, MARGIN, y, 8, { bold });
      y -= 14;
      for (let field = 0; field < ARTICLE_DETAILS_HEADERS.length; field += FIELDS_PER_ROW) {
        for (let col = 0; col < FIELDS_PER_ROW; col += 1) {
          const at = field + col;
          if (at >= ARTICLE_DETAILS_HEADERS.length) break;
          const x = MARGIN + col * fieldWidth;
          const header = ARTICLE_DETAILS_HEADERS[at]!.trim();
          const value = sheetValue(row[at]);
          await text(doc, page, font, cell(header, fieldWidth * 0.45), x, y, 6, { color: MUTED });
          await text(doc, page, font, cell(value, fieldWidth * 0.55), x + fieldWidth * 0.45, y, 6.5);
        }
        y -= ROW_H;
      }
      page.drawLine({
        start: { x: MARGIN, y: y + 4 },
        end: { x: MARGIN + width, y: y + 4 },
        thickness: 0.4,
        color: RULE,
      });
      y -= 8;
    }

    if (pageNo === totalPages) {
      y -= 8;
      const totals = manifest.totals;
      await text(
        doc,
        page,
        font,
        `Total articles: ${totals.count}    Total weight: ${(totals.weightGrams / 1000).toFixed(3)} kg    COD articles: ${totals.codCount}`,
        MARGIN,
        y,
        9,
        { bold }
      );
      const sigY = Math.min(y - 36, MARGIN + 50);
      const half = (width - 30) / 2;
      for (const [offset, title] of [
        [0, "Handed over by (merchant)"],
        [half + 30, "Received by (India Post official)"],
      ] as const) {
        page.drawLine({
          start: { x: MARGIN + offset, y: sigY },
          end: { x: MARGIN + offset + half, y: sigY },
          thickness: 0.6,
          color: INK,
        });
        await text(doc, page, font, title, MARGIN + offset, sigY - 12, 8.5);
        await text(doc, page, font, "Name, signature, date & office stamp", MARGIN + offset, sigY - 23, 7.5, {
          color: MUTED,
        });
      }
    }

    await text(doc, page, font, `Page ${pageNo} of ${totalPages}`, PAGE[0] - MARGIN, MARGIN - 16, 7.5, {
      color: MUTED,
      align: "right",
    });
    await text(doc, page, font, "Generated by PostBus · 49 ArticleDetails columns", MARGIN, MARGIN - 16, 7.5, {
      color: MUTED,
    });
  }

  return doc.save();
}
