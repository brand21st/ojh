"use client";

import { CheckCircle2, CircleSlash, Clock, Loader2, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Same as PENDING_ACTION_TTL_MS on the server. */
export const ACTION_TTL_MS = 15 * 60 * 1000;

export type SidekickActionResult = {
  message: string;
  applied: string[];
  skipped: Array<{ label: string; reason: string }>;
};

export type SidekickActionPreview = {
  title: string;
  items: Array<{ label: string; detail?: string }>;
  skipped: Array<{ label: string; reason: string }>;
  confirmLabel: string;
};

export type SidekickCardStatus = "pending" | "running" | "done" | "failed" | "cancelled" | "expired";

export type SidekickActionCard = {
  actionId: string;
  kind: string;
  preview: SidekickActionPreview;
  status: SidekickCardStatus;
  result: SidekickActionResult | null;
  /** When the server stops accepting a confirm (sidekick_pending_actions.expires_at). */
  expiresAt?: string | null;
};

/**
 * The status to show: a pending card past the action's expiresAt reads as expired. Without a
 * usable expiresAt (older responses), it falls back to the message's createdAt + 15 minutes.
 */
export function displayStatus(
  status: SidekickCardStatus,
  createdAt: string,
  now: number,
  expiresAt?: string | null
): SidekickCardStatus {
  if (status !== "pending") return status;
  const expires = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isFinite(expires)) return now >= expires ? "expired" : "pending";
  const created = Date.parse(createdAt);
  return Number.isFinite(created) && now - created > ACTION_TTL_MS ? "expired" : "pending";
}

const STATUS_BADGE: Record<Exclude<SidekickCardStatus, "pending">, { label: string; variant: "success" | "error" | "warning" | "default" }> = {
  running: { label: "Already in progress", variant: "warning" },
  done: { label: "Done", variant: "success" },
  failed: { label: "Failed", variant: "error" },
  cancelled: { label: "Cancelled", variant: "default" },
  expired: { label: "Expired", variant: "default" },
};

function SkippedList({ skipped, heading }: { skipped: Array<{ label: string; reason: string }>; heading: string }) {
  if (skipped.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted">{heading}</p>
      <ul className="space-y-1">
        {skipped.map((item, index) => (
          <li key={`${item.label}-${index}`} className="flex gap-2 text-[13px]">
            <CircleSlash className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
            <span>
              <span className="font-medium text-ink">{item.label}</span>
              <span className="text-muted"> — {item.reason}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A Sidekick proposal. Nothing happens until the merchant presses Confirm; both buttons are off
 * while a decision is in flight and gone once one is made. A pending card past its expiry
 * shows Expired with no buttons.
 */
export function ActionCard({
  card,
  createdAt,
  now,
  busy = false,
  onConfirm,
  onCancel,
}: {
  card: SidekickActionCard;
  createdAt: string;
  now: number;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const status = displayStatus(card.status, createdAt, now, card.expiresAt);
  const { preview, result } = card;
  const badge = status === "pending" ? null : STATUS_BADGE[status];

  return (
    <div
      className="max-w-[68ch] space-y-3 rounded-2xl border border-border bg-card p-4"
      data-sidekick-action={card.actionId}
      data-status={status}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-[15px] font-semibold text-ink">{preview.title}</p>
        {badge ? (
          <Badge variant={badge.variant} className="shrink-0">
            {status === "expired" ? <Clock className="mr-1 size-3" aria-hidden /> : null}
            {badge.label}
          </Badge>
        ) : null}
      </div>

      {preview.items.length > 0 ? (
        <ul className="space-y-1">
          {preview.items.map((item, index) => (
            <li key={`${item.label}-${index}`} className="text-[13px]">
              <span className="font-medium text-ink">{item.label}</span>
              {item.detail ? <span className="text-muted"> — {item.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      <SkippedList skipped={preview.skipped} heading="Won't be included" />

      {result && (status === "done" || status === "failed" || status === "running") ? (
        <div
          className={cn(
            "space-y-2 rounded-xl border p-3",
            status === "failed" ? "border-red-200 bg-red-50/60 dark:border-red-900/50 dark:bg-red-950/20" : "border-border bg-surface"
          )}
        >
          <p className="flex gap-2 text-[13px] text-ink">
            {status === "done" ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-hidden />
            ) : status === "failed" ? (
              <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" aria-hidden />
            ) : (
              <Loader2 className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
            )}
            <span>{result.message}</span>
          </p>
          {result.applied.length > 0 ? (
            <ul className="space-y-0.5 pl-5 text-[13px] text-ink">
              {result.applied.map((label, index) => (
                <li key={`${label}-${index}`} className="list-disc">
                  {label}
                </li>
              ))}
            </ul>
          ) : null}
          <SkippedList skipped={result.skipped} heading="Skipped" />
        </div>
      ) : null}

      {status === "pending" ? (
        <div className="flex gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={onConfirm}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {preview.confirmLabel || "Confirm"}
          </Button>
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}
