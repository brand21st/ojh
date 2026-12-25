import { aiConnectUrls } from "@/modules/ai-connect/urls";

/** Files an AI app may link to. It gets the link only: opening the file needs a PostBus sign-in. */
export const FILE_KINDS = {
  "shipping-label": { label: "Shipping label", download: (id: string) => `/api/v1/labels/${id}/shipping-slip` },
  "india-post-label": { label: "India Post label", download: (id: string) => `/api/v1/labels/${id}/latest` },
  "manifest-excel": { label: "Manifest Excel", download: (id: string) => `/api/v1/manifests/${id}/export?format=xlsx` },
  "manifest-india-post-excel": { label: "India Post manifest Excel", download: (id: string) => `/api/v1/manifests/${id}/india-post-excel` },
  "manifest-pdf": { label: "Manifest PDF", download: (id: string) => `/api/v1/manifests/${id}/export?format=pdf` },
  "sales-invoice": { label: "Sales invoice", download: (id: string) => `/api/v1/sales-invoices/${id}/download` },
  "shipping-invoice": { label: "Shipping invoice", download: (id: string) => `/api/v1/invoices/${id}/download` },
} as const;

export type FileKind = keyof typeof FILE_KINDS;

export const isFileKind = (value: string): value is FileKind => Object.hasOwn(FILE_KINDS, value);

/** The workspace is part of the path because sign-in keeps the path and drops anything after "?". */
export const filePath = (organizationId: string, kind: FileKind, id: string) => `/dashboard/files/${organizationId}/${kind}/${id}`;

export const fileLink = (organizationId: string, kind: FileKind, id: unknown) =>
  `${aiConnectUrls().issuer}${filePath(organizationId, kind, String(id))}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isFile = (workspaceId: string, kind: string, id: string): kind is FileKind =>
  isFileKind(kind) && UUID.test(workspaceId) && UUID.test(id);

/** Serves the file from the workspace in the link, whichever workspace the member is using. */
export const fileDownload = (workspaceId: string, kind: FileKind, id: string) => `/api/v1/ai-files/${workspaceId}/${kind}/${id}`;

/** The dashboard download behind `ai-files/{workspace}/{kind}/{id}`, or null for any other address. */
export function savedFileRoute([, workspaceId = "", kind = "", id = "", ...rest]: string[]) {
  if (rest.length || !isFile(workspaceId, kind, id)) return null;
  return { workspaceId, download: FILE_KINDS[kind].download(id) };
}
