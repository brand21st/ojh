import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FileOpener, SwitchWorkspace } from "@/components/ai-connect/file-opener";
import { PageHeader } from "@/components/dashboard/page-header";
import { isTransientAuthClass } from "@/lib/auth/session/classify";
import { getRequestAuthUser } from "@/lib/supabase/request-auth";
import { fileAccess } from "@/modules/ai-connect/file-access";
import { FILE_KINDS, filePath, isFileKind } from "@/modules/ai-connect/file-links";

export const metadata: Metadata = { title: "Open file", robots: { index: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Where file links given by ChatGPT and Claude land: sign in, check the workspace, then download. */
export default async function FilePage({ params }: { params: Promise<{ workspace: string; kind: string; id: string }> }) {
  const { workspace, kind, id } = await params;
  if (!isFileKind(kind) || !UUID.test(workspace) || !UUID.test(id)) notFound();

  const { supabase, user, classification } = await getRequestAuthUser();
  if (!user) {
    if (isTransientAuthClass(classification)) throw new Error("Sign-in could not be checked.");
    redirect(`/login?next=${encodeURIComponent(filePath(workspace, kind, id))}`);
  }

  const file = FILE_KINDS[kind];
  const access = await fileAccess(supabase, user.id, workspace);
  return (
    <div className="space-y-6">
      <PageHeader title={file.label} />
      {access.state === "open" ? <FileOpener label={file.label} url={file.download(id)} /> : null}
      {access.state === "switch" ? <SwitchWorkspace organizationId={workspace} name={access.workspaceName} /> : null}
      {access.state === "none" ? <p>You don&apos;t have access to this file. Ask the person who shared the link.</p> : null}
    </div>
  );
}
