import { parseReport, reportLabel, reportSlug, type ReportRequest } from "@/modules/ai-connect/reports/spec";
import { aiConnectUrls } from "@/modules/ai-connect/urls";

/** Files an AI app may link to. It gets the link only: opening the file needs a PostBus sign-in. */
export const FILE_KINDS = {
  "shipping-label": { label: "Shipping label", download: (id: string) => `/api/v1/labels/${id}/shipping-slip` },
  "india-post-label": { label: "India Post label", download: (id: string) => `/api/v1/labels/${id}/latest` },
  "manifest-excel": { label: "Manifest Excel", download: (id: string) => `/api/v1/manifests/${id}/export?format=xlsx` },
  "manifest-india-post-excel": { label: "India Post manifest Excel", download: (id: string) => `/api/v1/manifests/${id}/india-post-excel` },
  "manifest-csv": { label: "Manifest CSV", download: (id: string) => `/api/v1/manifests/${id}/export?format=csv` },
  "manifest-pdf": { label: "Manifest PDF", download: (id: string) => `/api/v1/manifests/${id}/export?format=pdf` },
  "sales-invoice": { label: "Sales invoice", download: (id: string) => `/api/v1/sales-invoices/${id}/download` },
  "shipping-invoice": { label: "Shipping invoice", download: (id: string) => `/api/v1/invoices/${id}/download` },
} as const;

export type FileKind = keyof typeof FILE_KINDS;

const isFileKind = (value: string): value is FileKind => Object.hasOwn(FILE_KINDS, value);

/** The workspace is part of the path because sign-in keeps the path and drops anything after "?". */
export const filePath = (organizationId: string, kind: string, id: string) => `/dashboard/files/${organizationId}/${kind}/${id}`;

export const fileLink = (organizationId: string, kind: FileKind, id: unknown) =>
  `${aiConnectUrls().issuer}${filePath(organizationId, kind, String(id))}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lists made into one file on opening. The id says which list, dates, status and format. */
const REPORT = "report";

export const reportLink = (organizationId: string, report: ReportRequest) =>
  `${aiConnectUrls().issuer}${filePath(organizationId, REPORT, reportSlug(report))}`;

/** The name and dashboard download of a linked file, or null when the link is not one PostBus gives. */
export function linkedFile(workspaceId: string, kind: string, id: string) {
  if (!UUID.test(workspaceId)) return null;
  if (kind === REPORT) {
    const report = parseReport(id);
    return report && { label: reportLabel(report), download: `/api/v1/ai-reports/${id}` };
  }
  if (!isFileKind(kind) || !UUID.test(id)) return null;
  return { label: FILE_KINDS[kind].label, download: FILE_KINDS[kind].download(id) };
}

/** Serves the file from the workspace in the link, whichever workspace the member is using. */
export const fileDownload = (workspaceId: string, kind: string, id: string) => `/api/v1/ai-files/${workspaceId}/${kind}/${id}`;

/** The dashboard download behind `ai-files/{workspace}/{kind}/{id}`, or null for any other address. */
export function savedFileRoute([, workspaceId = "", kind = "", id = "", ...rest]: string[]) {
  const file = rest.length ? null : linkedFile(workspaceId, kind, id);
  return file && { workspaceId, download: file.download };
}
