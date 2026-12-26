"use client";

import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Landmark } from "lucide-react";
import { Tile } from "@/components/ai-accountant/look";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/hooks/use-api";

/** Nothing is added to the books before this is answered: a sale posted without GST would be wrong. */
export function GstQuestion({ hasFigures, canEdit }: { hasFigures: boolean; canEdit: boolean }) {
  const client = useQueryClient();
  const no = useMutation({
    mutationFn: () => api("/api/v1/ai-accountant/settings", { method: "PATCH", body: JSON.stringify({ gstRegistered: false }) }),
    // Saving starts the update. The buttons stay off until the page knows that.
    onSuccess: () => client.invalidateQueries({ queryKey: ["ai-accountant"] }),
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <Card data-tone="amber" className="acct-tint p-5">
      <section aria-labelledby="gst-question" className="space-y-3">
        <h3 id="gst-question" className="flex items-center gap-2.5 text-base font-semibold text-ink">
          <Tile icon={Landmark} />
          Is your business registered for GST?
        </h3>
        <p className="text-sm text-muted">
          {hasFigures ? "The figures below are not updating until this is answered." : "Your books start after this is answered."} It decides how much of each sale is tax.
          {canEdit ? "" : " Ask the owner or an admin of this workspace to answer it."}
        </p>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="h-11 min-w-24" disabled={no.isPending} onClick={() => no.mutate()}>
              No
            </Button>
            <Link href="/dashboard/ai-accountant/settings?gst=yes#gst" className={buttonVariants({ variant: "secondary", className: "h-11 min-w-24" })}>
              Yes
            </Link>
          </div>
        ) : null}
      </section>
    </Card>
  );
}
