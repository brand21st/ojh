import type { Metadata } from "next";
import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { Logo } from "@/components/layout/logo";
import { Card } from "@/components/ui/card";
import { isTransientAuthClass } from "@/lib/auth/session/classify";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRequestAuthUser } from "@/lib/supabase/request-auth";
import { isAiConnectEnabled } from "@/modules/ai-connect/flags";
import { checkAuthorizeRequest } from "@/modules/ai-connect/oauth";
import { listConnectableWorkspaces } from "@/modules/ai-connect/tenant";
import { ConsentForm } from "./consent-form";

/** The on/off switch is read when the seller arrives, never at build time. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Connect to PostBus", robots: { index: false, follow: false } };

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main id="main-content" className="flex min-h-dvh flex-col items-center justify-center bg-surface px-4 py-8 sm:py-12">
      <div className="mb-6 sm:mb-8">
        <Logo href="/" />
      </div>
      <Card className="w-full max-w-[440px] p-6 sm:p-8">
        <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
        {children}
      </Card>
    </main>
  );
}

export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  if (!isAiConnectEnabled()) notFound();

  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(name, first);
  }
  const query = params.toString();
  const check = checkAuthorizeRequest(params);
  if (!check.ok) {
    if ("redirect" in check) redirect(check.redirect);
    return (
      <Shell title="This app can't connect to PostBus.">
        <p className="mt-3 text-sm text-muted">{check.show}</p>
      </Shell>
    );
  }

  const { user, classification } = await getRequestAuthUser();
  if (!user) {
    // A sign-in outage is not a signed-out seller; login would bounce them away from this request.
    if (isTransientAuthClass(classification)) {
      return (
        <Shell title="PostBus could not check your sign-in.">
          <p className="mt-3 text-sm text-muted">Wait a moment, then reload this page.</p>
        </Shell>
      );
    }
    redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`);
  }

  const { client } = check.request;
  return (
    <Shell title={`Connect ${client.name} to PostBus`}>
      <ConsentForm
        appName={client.name}
        appHost={client.host}
        email={user.email ?? ""}
        workspaces={await listConnectableWorkspaces(createAdminClient(), user.id)}
        query={query}
      />
    </Shell>
  );
}
