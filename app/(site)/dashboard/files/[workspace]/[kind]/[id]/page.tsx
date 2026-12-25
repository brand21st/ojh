import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FileOpener } from "@/components/ai-connect/file-opener";
import { PageHeader } from "@/components/dashboard/page-header";
import { requireWorkspaceTenant } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { FILE_KINDS, fileDownload, filePath, isFile } from "@/modules/ai-connect/file-links";

export const metadata: Metadata = { title: "Open file", robots: { index: false } };

/** Where file links given by ChatGPT and Claude land: sign in, check the workspace, then download. */
export default async function FilePage({ params }: { params: Promise<{ workspace: string; kind: string; id: string }> }) {
  const { workspace, kind, id } = await params;
  if (!isFile(workspace, kind, id)) notFound();

  const access = await requireWorkspaceTenant(workspace).catch((error: unknown) => {
    if (error instanceof AppError && (error.code === ERROR_CODES.AUTH_REQUIRED || error.code === ERROR_CODES.TENANT_ACCESS_DENIED)) return error;
    throw error;
  });
  if (access instanceof AppError && access.code === ERROR_CODES.AUTH_REQUIRED) {
    redirect(`/login?next=${encodeURIComponent(filePath(workspace, kind, id))}`);
  }

  const { label } = FILE_KINDS[kind];
  return (
    <div className="space-y-6">
      <PageHeader title={label} />
      {access instanceof AppError ? (
        <p>{access.message}</p>
      ) : (
        <>
          <p>From {access.organizationName}</p>
          <FileOpener label={label} url={fileDownload(workspace, kind, id)} />
        </>
      )}
    </div>
  );
}
