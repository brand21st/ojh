import { indiaPostMobile } from "@/modules/india-post/endpoints";
import { mapShipmentToArticle } from "@/modules/india-post/article-mapper";
import {
  ARTICLE_DETAILS_HEADERS,
  articleDetailsRow,
  articleDetailsWorkbook,
} from "@/modules/india-post/article-details-sheet";
import { indiaPostRequiresOtp } from "@/modules/india-post/spec";
import type { ManifestDetail, ManifestLine, ManifestSender } from "@/modules/manifests/service";
import { DEFAULT_INDIA_POST_SERVICE } from "@/types/domain";
import type { SheetCell } from "@/lib/xlsx/write";

export const MANIFEST_EXPORT_HEADERS = ARTICLE_DETAILS_HEADERS;

const BOM = String.fromCharCode(0xfeff);
const CRLF = String.fromCharCode(13, 10);

export type ManifestExportSender = Pick<
  ManifestSender,
  "name" | "company" | "line1" | "city" | "state" | "pincode" | "phone"
> & { line2?: string | null };

function mobileCell(phone?: string | null) {
  return indiaPostMobile(phone) ?? phone ?? "";
}

export function manifestLineToArticleRow(
  line: ManifestLine,
  sender: ManifestExportSender,
  serial: number
): SheetCell[] {
  const serviceCode = line.serviceCode || DEFAULT_INDIA_POST_SERVICE;
  const draft = mapShipmentToArticle({
    orderNumber: line.orderNumber ?? undefined,
    shipmentId: line.shipmentId,
    serviceCode,
    customerId: "",
    contractId: "",
    barcode: (line.barcode || "").toUpperCase(),
    officeId: "",
    originPin: sender.pincode || "",
    weightGrams: Number(line.weightGrams) || 0,
    lengthCm: line.lengthCm,
    widthCm: line.widthCm,
    heightCm: line.heightCm,
    senderName: sender.name,
    senderCompany: sender.company,
    senderLine1: sender.line1,
    senderLine2: sender.line2,
    senderCity: sender.city || "",
    senderState: sender.state || "",
    senderPin: sender.pincode || "",
    senderMobile: mobileCell(sender.phone),
    receiverName: line.consignee ?? "",
    receiverCompany: line.company || line.consignee || "",
    receiverLine1: line.line1 ?? "",
    receiverLine2: line.line2 ?? "",
    receiverLine3: line.line3 ?? "",
    receiverCity: line.city ?? "",
    receiverState: line.state ?? "",
    receiverPin: line.pincode ?? "",
    receiverMobile: mobileCell(line.phone),
    receiverEmail: line.email ?? undefined,
    paymentMode: line.paymentMode,
    codAmount: Number(line.codAmount) || 0,
    bulkReference: line.orderNumber ?? undefined,
  });
  return articleDetailsRow({ ...draft, otp: indiaPostRequiresOtp(serviceCode) }, serial);
}

export function manifestExportRows(manifest: ManifestDetail, sender: ManifestExportSender) {
  return manifest.lines.map((line, index) => manifestLineToArticleRow(line, sender, index + 1));
}

export function manifestFileBase(manifest: Pick<ManifestDetail, "number" | "date" | "officeId">) {
  const base = manifest.number ?? `MF-DRAFT-${manifest.date.replace(/-/g, "")}-${manifest.officeId ?? "NA"}`;
  return base.replace(/[^A-Za-z0-9._-]/g, "_");
}

function csvValue(value: SheetCell) {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return value;
}

function csvCell(value: SheetCell) {
  const raw = String(csvValue(value));
  const safe = typeof value === "string" && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function manifestCsv(manifest: ManifestDetail, sender: ManifestExportSender) {
  const rows = [MANIFEST_EXPORT_HEADERS as readonly SheetCell[], ...manifestExportRows(manifest, sender)];
  return BOM + rows.map((row) => row.map(csvCell).join(",")).join(CRLF) + CRLF;
}

export async function manifestXlsx(manifest: ManifestDetail, sender: ManifestExportSender) {
  return articleDetailsWorkbook(manifestExportRows(manifest, sender));
}
