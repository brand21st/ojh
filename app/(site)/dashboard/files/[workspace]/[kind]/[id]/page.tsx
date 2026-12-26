import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FileOpener } from "@/components/ai-connect/file-opener";
import { PageHeader } from "@/components/dashboard/page-header";
import { requireWorkspaceTenant } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { fileDownload, filePath, linkedFile } from "@/modules/ai-connect/file-links";

export const metadata: Metadata = { title: "Open file", robots: { index: false } };

/** Where file links given by ChatGPT and Claude land: sign in, check the workspace, then download. */
export default async function FilePage({ params }: { params: Promise<{ workspace: string; kind: string; id: string }> }) {
  const { workspace, kind, id } = await params;
  const file = linkedFile(workspace, kind, id);
  if (!file) notFound();

  const access = await requireWorkspaceTenant(workspace).catch((error: unknown) => {
    if (error instanceof AppError && (error.code === ERROR_CODES.AUTH_REQUIRED || error.code === ERROR_CODES.TENANT_ACCESS_DENIED)) return error;
    throw error;
  });
  if (access instanceof AppError && access.code === ERROR_CODES.AUTH_REQUIRED) {
    redirect(`/login?next=${encodeURIComponent(filePath(workspace, kind, id))}`);
  }

  return (
    <div className="space-y-6">
      <PageHeader title={file.label} />
      {access instanceof AppError ? (
        <p>{access.message}</p>
      ) : (
        <>
          <p>From {access.organizationName}</p>
          <FileOpener label={file.label} url={fileDownload(workspace, kind, id)} />
        </>
      )}
    </div>
  );
}
