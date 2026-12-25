"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { INSTAGRAM_QUERY, LoadError, Notice, putInCache, saveSettings, type InstagramConnection } from "@/components/instagram/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { formatCurrency, formatNumber } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";
import type { InstagramStats } from "@/modules/instagram/stats";

type StoreProblem = InstagramView["storeProblem"];
type Billing = InstagramView["billing"];

const fixLink = (href: string, label: string) => (
  <Link href={href} className={buttonVariants({ variant: "secondary", size: "sm", className: "max-sm:h-11" })}>
    {label}
  </Link>
);

const TOP_UP = {
  wallet: { text: "Recharge your wallet, and new messages are answered again.", href: "/dashboard/wallet", label: "Recharge wallet" },
  credits: { text: "Add AI credits, and new messages are answered again.", href: "/dashboard/billing#ai-credits", label: "Add AI credits" },
  unknown: { text: "Top up your balance, and new messages are answered again.", href: "/dashboard/billing", label: "Open billing" },
};

/** Why the AI is not answering, and what ends it. */
function PauseNotice({ reason, billing }: { reason: NonNullable<InstagramConnection["pauseReason"]>; billing: Billing }) {
  const me = useMe().data;
  const canPay = meCan(me, "org.billing");
  const askOwner = canPay ? null : <p>Ask the owner of this workspace.</p>;
  if (reason === "plan") {
    return (
      <Notice title="AI replies are paused: your PostBus plan has ended" action={canPay ? fixLink("/dashboard/billing#plans", "Choose a plan") : null}>
        <p>Customers get no automatic answer. New messages are answered again once a plan is active.</p>
        {askOwner}
      </Notice>
    );
  }
  if (reason === "credits") {
    const topUp = TOP_UP[billing ?? "unknown"];
    return (
      <Notice
        title="AI replies are paused: your AI balance is used up"
        action={canPay ? fixLink(topUp.href, topUp.label) : null}
      >
        <p>{topUp.text} Messages that came in while paused are not answered by AI.</p>
        {askOwner}
      </Notice>
    );
  }
  return (
    <Notice title="AI replies are paused until tomorrow" action={fixLink("/contact", "Ask for a higher limit")}>
      <p>Today&apos;s limit of 1,000 AI replies is reached. Answer waiting customers yourself in Chats.</p>
    </Notice>
  );
}

const STORE_FIX = {
  unpublished: { text: "Your Mini Store is not published. The AI sends customers there to buy.", href: "/dashboard/store-builder", label: "Open Store Builder" },
  no_products: { text: "Your Mini Store has no visible products. The AI needs at least one.", href: "/dashboard/inventory", label: "Open Inventory" },
};

export function StoreNotice({ problem, aiOn }: { problem: NonNullable<StoreProblem>; aiOn: boolean }) {
  const fix = STORE_FIX[problem];
  return (
    <Notice title={aiOn ? "The AI cannot answer right now" : "One thing to fix before you turn on AI replies"} action={fixLink(fix.href, fix.label)}>
      <p>{fix.text}</p>
    </Notice>
  );
}

const PERIODS = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

function Numbers() {
  const [days, setDays] = useState("30");
  const query = useQuery({
    queryKey: ["instagram", "stats", days],
    queryFn: () => api<InstagramStats>(`/api/v1/instagram/stats?days=${days}`),
  });
  const stats = query.data;
  const tiles: Array<[label: string, value: ReactNode]> = [
    ["Chats", formatNumber(stats?.chats)],
    ["Buy now taps", formatNumber(stats?.taps)],
    ["Orders", formatNumber(stats?.orders)],
    ["Sales", formatCurrency(stats && Math.round(stats.sales)).replace(/\.00$/, "")],
  ];
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle as="h2">Results</CardTitle>
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger aria-label="Period" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((period) => (
              <SelectItem key={period.value} value={period.value}>
                {period.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      {query.isError && !stats ? (
        <LoadError what="Your numbers" onRetry={() => void query.refetch()} />
      ) : (
        <CardContent className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-xl border border-border p-4">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums text-ink [overflow-wrap:anywhere] sm:text-2xl">
                  {stats ? value : <Skeleton className="h-8 w-16" />}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted">
            Orders and sales are an estimate: orders placed in the same browser within 7 days of a Buy now tap.
          </p>
        </CardContent>
      )}
    </Card>
  );
}

function freeRepliesText(free: NonNullable<InstagramView["freeReplies"]>, billing: Billing) {
  const price = billing === "wallet" ? "uses ₹0.20 from your wallet" : billing === "credits" ? "uses 1 AI credit" : "is charged";
  if (free.total === 0) return `Each AI reply ${price}.`;
  if (free.left === 0) return `This month's ${formatNumber(free.total)} free replies are used up. From now on, each AI reply ${price}.`;
  return `Free replies left: ${formatNumber(free.left)} of ${formatNumber(free.total)}. After that, each AI reply ${price}. Free replies start again on the 1st.`;
}

export function Overview({
  view,
  connection,
  canManage,
  onTry,
}: {
  view: InstagramView;
  connection: InstagramConnection;
  canManage: boolean;
  onTry: () => void;
}) {
  const queryClient = useQueryClient();
  const { aiOn, pauseReason } = connection;
  const { storeProblem, freeReplies, billing } = view;
  const live = connection.status !== "DISCONNECTED";
  const turn = useMutation({
    mutationFn: (on: boolean) => saveSettings({ aiOn: on }),
    onSuccess: async (next) => {
      await putInCache(queryClient, INSTAGRAM_QUERY.queryKey, next);
      toast.success(next.connection?.aiOn ? "AI replies are on." : "AI replies are off.");
    },
    onError: (error: Error) => {
      toast.error(error.message);
      void queryClient.invalidateQueries({ queryKey: INSTAGRAM_QUERY.queryKey, exact: true });
    },
  });
  const shown = turn.isPending ? turn.variables : aiOn;

  return (
    <div className="space-y-6">
      {live && pauseReason ? <PauseNotice reason={pauseReason} billing={billing} /> : null}
      {live && storeProblem && (canManage || aiOn) ? <StoreNotice problem={storeProblem} aiOn={aiOn} /> : null}
      {live ? (
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-4">
            <div className="min-w-0 space-y-1.5">
              <CardTitle as="h2">
                <Label htmlFor="instagram-ai" className="text-base font-semibold">
                  AI replies
                </Label>
              </CardTitle>
              <CardDescription>
                {aiOn ? "The AI answers customer messages from your products, prices and policies." : "Off. Customer messages wait for you in Chats."}
              </CardDescription>
            </div>
            {canManage ? (
              <span className="flex min-h-11 shrink-0 items-center">
                <Switch
                  id="instagram-ai"
                  className="relative after:absolute after:-inset-2.5"
                  checked={shown}
                  // Turning it off always works.
                  disabled={turn.isPending || (!aiOn && storeProblem !== null)}
                  onCheckedChange={(on) => turn.mutate(on)}
                />
              </span>
            ) : (
              <span className="shrink-0 text-sm font-medium">{aiOn ? "On" : "Off"}</span>
            )}
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {freeReplies ? <p>{freeRepliesText(freeReplies, billing)}</p> : null}
            {canManage && !aiOn && !storeProblem ? (
              <div className="flex flex-col gap-3 rounded-xl bg-surface-soft p-4 sm:flex-row sm:items-center sm:justify-between">
                <p>First see how the AI answers. Then turn it on here.</p>
                <Button variant="secondary" size="sm" className="shrink-0 self-start max-sm:h-11" onClick={onTry}>
                  Try the AI
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
      <Numbers />
    </div>
  );
}
