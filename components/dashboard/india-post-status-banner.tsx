"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import { api } from "@/lib/hooks/use-api";
import type { ServiceNotice, ServiceStatusResponse } from "@/types/service-status";

const DISMISS_KEY = "postbus.india-post-recovered-dismissed";
const POLL_MS = 2 * 60_000;

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function readDismissed() {
  try {
    return window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

export function IndiaPostStatusNotice({ notice, onDismiss }: { notice: ServiceNotice; onDismiss?: () => void }) {
  if (notice.state === "down") {
    return (
      <div
        role="status"
        className="mb-4 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-900 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
      >
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p className="min-w-0 flex-1">
          <strong className="font-semibold">India Post is not responding</strong> since{" "}
          {timeFormat.format(new Date(notice.since))}. Booking, PIN code checks and tracking may fail until it is back.
          PostBus retries bookings that fail because of this, so you don&apos;t need to book them again.
        </p>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="mb-4 flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200"
    >
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">India Post is working again.</strong> It was down from{" "}
        {timeFormat.format(new Date(notice.downSince))} to {timeFormat.format(new Date(notice.since))}. Waiting bookings
        retry on their own within 2 hours. Click Book on a shipment to send it now.
      </p>
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 rounded-md p-0.5 opacity-70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        onClick={onDismiss}
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** Shown on every dashboard page while India Post is down, and for 2 hours after it is back. */
export function IndiaPostStatusBanner() {
  const [dismissed, setDismissed] = useState(readDismissed);
  const status = useQuery({
    queryKey: ["service-status"],
    queryFn: () => api<ServiceStatusResponse>("/api/v1/service-status"),
    refetchInterval: POLL_MS,
    staleTime: POLL_MS / 2,
    retry: false,
  });
  const notice = status.data?.indiaPost;
  // Dismissing covers this recovery only. The next one has another time.
  if (!notice || (notice.state === "recovered" && notice.since === dismissed)) return null;
  return (
    <IndiaPostStatusNotice
      notice={notice}
      onDismiss={() => {
        try {
          window.localStorage.setItem(DISMISS_KEY, notice.since);
        } catch {
          // It stays hidden until the page is reloaded.
        }
        setDismissed(notice.since);
      }}
    />
  );
}
