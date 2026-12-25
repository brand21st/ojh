"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate, formatPaise } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";

export type AutopayInfo = {
  available: boolean;
  on: boolean;
  status: string | null;
  planName: string | null;
  amountPaise: number | null;
  startAt: string | null;
};

function autopayMessage(autopay: AutopayInfo) {
  const amount = `${formatPaise(autopay.amountPaise)} a month${autopay.planName ? ` for ${autopay.planName}` : ""}`;
  if (autopay.status === "halted") return "We could not collect your payment. Pay for a plan below, or turn on autopay again.";
  if (autopay.status === "paused") return "Autopay is paused. Contact support if you did not ask for this.";
  if (autopay.status === "pending") return `The last payment did not go through. We will try again soon. ${amount}.`;
  if (autopay.status === "authenticated" && autopay.startAt) return `${amount}. First payment on ${formatDate(autopay.startAt)}.`;
  if (autopay.on) return `${amount}, taken automatically.`;
  return "Turn it on with any monthly plan below. Your free days or paid month finish first, and you can turn it off anytime.";
}

export function AutopayCard({ autopay }: { autopay: AutopayInfo }) {
  const client = useQueryClient();
  const stop = useMutation({
    mutationFn: () => api("/api/v1/billing/autopay/stop", { method: "POST", body: JSON.stringify({}) }),
    onSuccess: () => {
      toast.success("Autopay is off. Your plan stays active until the current period ends.");
      client.invalidateQueries({ queryKey: ["billing"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const failed = autopay.status === "halted" || autopay.status === "paused";
  if (!autopay.available && !autopay.on && !failed) return null;

  return (
    <Card>
      <CardHeader>
        <CardDescription>Autopay</CardDescription>
        <CardTitle className="text-base">{autopay.on ? "On" : failed ? "Needs attention" : "Off"}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="min-w-0 flex-1 text-muted">{autopayMessage(autopay)}</p>
        {autopay.on || failed ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={stop.isPending}
            onClick={() => {
              if (window.confirm("Turn off autopay? Your plan stays active until the current period ends.")) stop.mutate();
            }}
          >
            {stop.isPending ? "Turning off…" : "Turn off autopay"}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
