"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Gift } from "lucide-react";
import { toast } from "sonner";
import { teamName, type CrmTeamMember } from "@/components/admin/crm/crm-shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/hooks/use-api";
import { formatDate } from "@/lib/format";

export type TrialReopen = { days: number; grantedBy: string | null; grantedAt: string } | null;

/** 3- or 7-day reopen with the same confirm copy as the account card. */
export function TrialReopenActions({
  organizationId,
  merchantName,
  compact = false,
}: {
  organizationId: string;
  merchantName: string;
  compact?: boolean;
}) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState<3 | 7 | null>(null);
  const reopen = useMutation({
    mutationFn: (value: 3 | 7) =>
      api<{ trialEnd: string }>(`/api/admin/crm/accounts/${organizationId}/reopen-trial`, {
        method: "POST",
        body: JSON.stringify({ days: value }),
      }),
    onSuccess: async (result) => {
      toast.success(`Trial reopened until ${formatDate(result.trialEnd)}.`);
      setDays(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "crm"] });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Could not reopen the trial.");
      setDays(null);
    },
  });

  const endPreview = days ? formatDate(new Date(Date.now() + days * 86_400_000).toISOString()) : "";
  return (
    <>
      <div className={compact ? "flex flex-col gap-1" : "flex gap-1.5"}>
        <Button size="sm" variant="secondary" disabled={reopen.isPending} onClick={() => setDays(3)}>
          Give 3-day trial
        </Button>
        <Button size="sm" disabled={reopen.isPending} onClick={() => setDays(7)}>
          Give 7-day trial
        </Button>
      </div>
      <Dialog open={days !== null} onOpenChange={(open) => !open && !reopen.isPending && setDays(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Give a {days}-day trial?</DialogTitle>
            <DialogDescription>
              {merchantName} gets a {days}-day trial ending {endPreview}. This can only be done once per merchant.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" disabled={reopen.isPending} onClick={() => setDays(null)}>
              Cancel
            </Button>
            <Button disabled={reopen.isPending || days === null} onClick={() => days && reopen.mutate(days)}>
              {reopen.isPending ? "Reopening…" : `Give ${days}-day trial`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Win-back for expired, never-paid trials: one 3- or 7-day trial per merchant (crm_reopen_trial).
 * Shows the buttons while unused, and who gave it once used.
 */
export function TrialReopenCard({
  organizationId,
  merchantName,
  eligible,
  trialReopen,
  team,
}: {
  organizationId: string;
  merchantName: string;
  eligible: boolean;
  trialReopen: TrialReopen;
  team: CrmTeamMember[] | undefined;
}) {
  if (trialReopen) {
    return (
      <p className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted">
        <Gift className="size-4 text-brand" />
        {trialReopen.days}-day trial given by {teamName(team, trialReopen.grantedBy)} on {formatDate(trialReopen.grantedAt)}.
      </p>
    );
  }
  if (!eligible) return null;

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-brand/30 bg-rose-50/60 px-3 py-2.5 sm:flex-row sm:items-center dark:bg-rose-950/20">
      <p className="flex flex-1 items-center gap-2 text-sm">
        <Gift className="size-4 text-brand" />
        <span>
          <b>Win back with a trial.</b> Their trial ended without paying. You can reopen it once.
        </span>
      </p>
      <TrialReopenActions organizationId={organizationId} merchantName={merchantName} />
    </div>
  );
}
