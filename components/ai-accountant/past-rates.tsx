"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAccountantStatus, useReadOnly } from "@/components/ai-accountant/shell";
import { Button } from "@/components/ui/button";
import { CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDate } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";

/** Brings the GST of past orders to the current rates, after asking. Only for registered sellers who can change the books. */
export function PastRates() {
  const readOnly = useReadOnly();
  const me = useMe();
  const status = useAccountantStatus().data;
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const apply = useMutation({
    mutationFn: () => api("/api/v1/ai-accountant/gst/apply-rates", { method: "POST", body: "{}" }),
    onSuccess: () => {
      setAsking(false);
      toast.success("Updating your past orders. New figures appear in a few minutes.");
      void client.invalidateQueries({ queryKey: ["ai-accountant"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  if (readOnly || !status?.gst.registered || !status.gst.answered || !meCan(me.data, "accounting.write")) return null;
  const { booksFrom, gst } = status;
  const from = gst.chargedFrom && gst.chargedFrom > booksFrom ? gst.chargedFrom : booksFrom;

  return (
    <CardContent className="space-y-2">
      <p className="text-sm text-muted">Past orders keep the rate they were recorded with. If that rate was wrong, you can bring them to your current rates.</p>
      <Button size="sm" variant="secondary" onClick={() => setAsking(true)}>
        Use my current GST rates for past orders
      </Button>
      <Dialog open={asking} onOpenChange={(open) => !apply.isPending && setAsking(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Use your current GST rates for past orders?</DialogTitle>
            <DialogDescription>This counts for orders booked from {formatDate(from)}.</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink">
            <li>GST and profit of past months change.</li>
            <li>Orders already returned keep their GST.</li>
            <li>Orders with a product that has no GST rate are left as they are.</li>
            <li>If you have already filed the GST return for one of these months, check with your CA first.</li>
          </ul>
          <DialogFooter>
            <Button variant="secondary" disabled={apply.isPending} onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button disabled={apply.isPending} onClick={() => apply.mutate()}>
              Use current rates
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CardContent>
  );
}
