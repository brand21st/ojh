"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useAccountantStatus, useReadOnly, type AccountantStatus } from "@/components/ai-accountant/shell";
import { countOf } from "@/components/ai-accountant/shared";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";
import { cn } from "@/lib/utils";

const GIVE_UP_MS = 3 * 60_000;
const SLOW_MS = 30 * 60_000;

/** Workspaces whose first update was asked for since the page was loaded. */
const firstUpdateAsked = new Set<string>();

/**
 * `waiting`: asked for three minutes ago and still not started. `never`: no figures and no update on
 * its way. `unanswered`: nothing runs before the seller has said if GST applies.
 */
export type UpdatePhase = "loading" | "unanswered" | "never" | "updating" | "slow" | "waiting" | "failed" | "done";

/** The figures on the page: when they were updated (null for never, undefined while loading). */
type Figures = { from: string | null | undefined; failed: boolean };

export const isUpdating = (status: AccountantStatus) => status.update.state === "queued" || status.update.state === "running";
const signatureOf = (status: AccountantStatus) => JSON.stringify([status.update, status.lastSyncedAt]);

type Asked = { queued: boolean; unanswered?: true };

/** Asks for an update. `onQueued` runs before the button is free again. */
export function useQueueUpdate(onQueued?: () => Promise<unknown>) {
  const client = useQueryClient();
  // `quiet` is for the update the page asks for by itself.
  return useMutation<Asked, Error, { quiet: boolean }>({
    mutationFn: () => api<Asked>("/api/v1/ai-accountant/ledger/sync", { method: "POST", body: "{}" }),
    onSuccess: async ({ queued, unanswered }, { quiet }) => {
      if (unanswered) toast.warning("First say if your business is registered for GST. Then your books update.");
      else if (!quiet) toast.success(queued ? "Updating your books. New figures appear in a few minutes." : "An update is already waiting to start.");
      await (onQueued ? onQueued() : client.invalidateQueries({ queryKey: ["ai-accountant"] }));
    },
    onError: (error) => toast.error(error.message),
  });
}

/** Follows the update of the books: checks on it while it runs, loads the new figures after it and asks for the very first one. */
export function useBooksUpdate(figures: Figures) {
  const client = useQueryClient();
  const readOnly = useReadOnly();
  const me = useMe();
  const canEdit = !readOnly && meCan(me.data, "accounting.write");
  // After asking, the state can stay as it was until the job starts.
  const [waiting, setWaiting] = useState<{ signature: string; gaveUp: boolean } | null>(null);
  const query = useAccountantStatus({ keepChecking: waiting !== null && !waiting.gaveUp });
  const { data: status, refetch } = query;
  if (waiting && status && signatureOf(status) !== waiting.signature) setWaiting(null);

  // An update that does not say since when it waits counts from when this page first saw it.
  const [seenAt, setSeenAt] = useState<number | null>(null);
  const undated = Boolean(status && isUpdating(status) && !(status.update.startedAt ?? status.update.queuedAt));
  if (undated !== (seenAt !== null)) setSeenAt(undated ? query.dataUpdatedAt : null);

  const queue = useQueueUpdate(async () => {
    const { data } = await refetch();
    if (data) setWaiting(isUpdating(data) ? null : { signature: signatureOf(data), gaveUp: false });
  });

  useEffect(() => {
    if (!waiting || waiting.gaveUp) return;
    const timer = setTimeout(async () => {
      await refetch();
      setWaiting((current) => current && { ...current, gaveUp: true });
    }, GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [waiting, refetch]);

  // The figures say themselves when they are from, so an update that ends unseen is noticed too.
  const updatedAt = status?.lastSyncedAt ?? null;
  const newerExists = updatedAt !== null && figures.from !== undefined && Date.parse(updatedAt) > Date.parse(figures.from ?? "1970-01-01");
  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!newerExists || refreshedFor.current === updatedAt) return;
    refreshedFor.current = updatedAt;
    void client.invalidateQueries({ queryKey: ["ai-accountant"] });
  }, [newerExists, updatedAt, client]);

  const organizationId = me.data?.organization?.id;
  const neverUpdated = status?.lastSyncedAt === null && !figures.from;
  const asksFirst = Boolean(neverUpdated && status.gst.answered && status.update.state === "idle" && canEdit && organizationId && !firstUpdateAsked.has(organizationId));
  const { mutate } = queue;
  useEffect(() => {
    if (!asksFirst || firstUpdateAsked.has(organizationId!)) return;
    firstUpdateAsked.add(organizationId!);
    mutate({ quiet: true });
  }, [asksFirst, organizationId, mutate]);

  function phaseNow(): UpdatePhase {
    if (status && !status.gst.answered) return "unanswered";
    if (queue.isPending || asksFirst) return "updating";
    if (!status) return query.isError && figures.from !== undefined ? (figures.from ? "done" : "never") : "loading";
    if (isUpdating(status)) {
      const { startedAt, queuedAt } = status.update;
      const since = startedAt ?? queuedAt;
      return query.dataUpdatedAt - (since ? Date.parse(since) : (seenAt ?? query.dataUpdatedAt)) >= SLOW_MS ? "slow" : "updating";
    }
    if (waiting) return waiting.gaveUp ? "waiting" : "updating";
    if (status.update.state === "failed") return "failed";
    if (newerExists && !figures.failed) return "updating";
    if (neverUpdated) return me.isPending ? "loading" : "never";
    return "done";
  }

  return {
    phase: phaseNow(),
    status,
    canEdit,
    /** When the figures on the page are from. */
    from: figures.from ?? updatedAt,
    ask: () => mutate({ quiet: false }),
  };
}

export type BooksUpdate = ReturnType<typeof useBooksUpdate>;

function updateLine({ phase, from, status }: BooksUpdate) {
  const figuresFrom = from ? ` Figures are from ${formatDate(from, true)}.` : "";
  const refused = status?.update.failed ?? 0;
  switch (phase) {
    case "loading":
      return "";
    case "unanswered":
      return from ? `${figuresFrom.trim()} They are not updating until you answer the GST question.` : "";
    case "never":
      return "Your books have not been updated yet.";
    case "updating":
      return "Updating your books…";
    case "slow":
      return `This is taking longer than usual.${figuresFrom}`;
    case "waiting":
      return "Still waiting to start. You can leave this page.";
    case "failed":
      return `Last update failed.${figuresFrom}`;
    case "done":
      return `Updated ${formatDate(from, true)}.${refused ? ` ${countOf(refused, "entry", "entries")} could not be added.` : ""}`;
  }
}

/** How fresh the figures are, and the button to update them. */
export function UpdateBar({ update }: { update: BooksUpdate }) {
  const { phase, status, canEdit, ask } = update;
  const refused = phase === "done" && Boolean(status?.update.failed);
  const warn = phase === "failed" || phase === "slow" || refused;
  const busy = phase === "updating" || phase === "loading";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p role="status" aria-live="polite" className={cn("text-sm", warn ? "text-amber-700 dark:text-amber-300" : "text-muted")}>
        {updateLine(update)}
      </p>
      {canEdit && phase !== "unanswered" ? (
        <Button size="sm" variant="secondary" className="h-10" disabled={busy} onClick={ask}>
          <RefreshCw className={cn("size-4", phase === "updating" && "motion-safe:animate-spin")} />
          {warn || phase === "waiting" ? "Try again" : "Update now"}
        </Button>
      ) : null}
    </div>
  );
}
