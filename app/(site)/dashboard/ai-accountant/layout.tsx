import { Suspense, type ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { FrameSkeleton } from "@/components/ai-accountant/skeletons";
import { AccountantShell } from "@/components/ai-accountant/shell";
import { AI_ACCOUNTANT_SLUG } from "@/modules/addons/constants";
import { getAddonAccessMode } from "@/modules/addons/entitlements";
import { getRequestAuthUser } from "@/lib/supabase/request-auth";
import { getRequestWorkspaceId } from "@/lib/supabase/request-workspace";

async function Access({ children }: { children: ReactNode }) {
  const auth = await getRequestAuthUser();
  if (!auth.user) redirect("/login?next=/dashboard/ai-accountant");
  const organizationId = await getRequestWorkspaceId();
  if (!organizationId) notFound();
  const mode = await getAddonAccessMode(auth.supabase, organizationId, AI_ACCOUNTANT_SLUG);
  if (mode === "NONE") notFound();
  return <AccountantShell accessMode={mode}>{children}</AccountantShell>;
}

/** The outline shows at once, while the access of the workspace is checked. */
export default function AiAccountantLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<FrameSkeleton />}>
      <Access>{children}</Access>
    </Suspense>
  );
}
