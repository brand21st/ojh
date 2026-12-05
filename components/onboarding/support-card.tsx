"use client";

import { useMutation } from "@tanstack/react-query";
import { Copy, LifeBuoy, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { WhatsAppLogo } from "@/components/brand/whatsapp-logo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/hooks/use-api";
import { trackOnboarding } from "@/lib/hooks/use-onboarding";
import type { SupportSummary } from "@/modules/onboarding/support-summary";

/**
 * "Need help?" card. The summary is built on the server from statuses and reason codes only;
 * it never carries passwords, tokens, raw provider errors, phones or full contract IDs.
 */
export function OnboardingSupportCard() {
  const summary = useMutation({
    mutationFn: () => api<SupportSummary>("/api/v1/onboarding/support-summary"),
  });

  async function openWhatsapp() {
    trackOnboarding("onboarding_help_requested", { source: "support_card" });
    // Open the tab synchronously (inside the click) so popup blockers allow it. "noopener" would make
    // window.open return null, so the opener link is cut by hand instead.
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    try {
      const data = await summary.mutateAsync();
      if (popup) popup.location.href = data.whatsappUrl;
      else window.open(data.whatsappUrl, "_blank", "noopener,noreferrer");
    } catch {
      popup?.close();
      toast.error("Could not prepare the support message. Try again.");
    }
  }

  async function copy() {
    try {
      const data = summary.data ?? (await summary.mutateAsync());
      await navigator.clipboard.writeText(data.text);
      toast.success("Setup summary copied. Paste it into your message to support.");
    } catch {
      toast.error("Could not copy the summary.");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <LifeBuoy className="size-4 text-brand" aria-hidden /> Need help with setup?
        </CardTitle>
        <CardDescription>
          Message the PostBus team on WhatsApp. We attach your setup progress so you do not have to explain it, and we
          never include your passwords or API keys.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={openWhatsapp} disabled={summary.isPending}>
          <WhatsAppLogo className="size-4" /> Chat on WhatsApp
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={copy} disabled={summary.isPending}>
          <Copy /> Copy setup summary
        </Button>
        <a
          href="/dashboard/support"
          className="inline-flex h-9 items-center gap-2 px-2 text-xs font-semibold text-brand hover:underline"
        >
          <MessageCircle className="size-4" aria-hidden /> Open a ticket
        </a>
      </CardContent>
    </Card>
  );
}
