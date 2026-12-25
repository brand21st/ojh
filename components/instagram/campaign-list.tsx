"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Megaphone, Plus } from "lucide-react";
import { toast } from "sonner";
import { CampaignEditor, NEW_CAMPAIGN } from "@/components/instagram/campaign-editor";
import { CAMPAIGNS, CAMPAIGNS_KEY, CampaignStatusBadge, GoodToKnow, productWarning, statusNow, whenText } from "@/components/instagram/campaign-parts";
import { indiaTime } from "@/components/instagram/india-time";
import type { LeaveGuard } from "@/components/instagram/leave-guard";
import { STORE_FIX, fixLink } from "@/components/instagram/overview";
import { INSTAGRAM_QUERY, LoadError, NotRefreshing, Notice, errorText, putInCache, saveSettings, type InstagramConnection } from "@/components/instagram/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { formatCurrency, formatNumber } from "@/lib/format";
import { ApiError, api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";
import { cn } from "@/lib/utils";
import type { CampaignListView, CampaignRow } from "@/modules/instagram/campaign-dashboard";

const useCampaigns = (archived: boolean, enabled = true) =>
  useQuery({
    queryKey: [...CAMPAIGNS_KEY, archived ? "archived" : "open"],
    queryFn: () => api<CampaignListView>(`${CAMPAIGNS}${archived ? "?archived=1" : ""}`),
    enabled,
    refetchInterval: 60_000,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });

// ---------------------------------------------------------------- the switch and what is wrong

function useRepliesSwitch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => saveSettings({ commentsOn: on }),
    onSuccess: async (next) => {
      await putInCache(queryClient, INSTAGRAM_QUERY.queryKey, next);
      toast.success(next.connection?.commentsOn ? "Campaign replies are on." : "Campaign replies are off.");
    },
    onError: (error) => {
      toast.error(errorText(error));
      void queryClient.invalidateQueries({ queryKey: INSTAGRAM_QUERY.queryKey, exact: true });
    },
  });
}

function RepliesSwitch({ on, canManage }: { on: boolean; canManage: boolean }) {
  const turn = useRepliesSwitch();
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <CardTitle as="h2">
            <Label htmlFor="instagram-campaigns" className="text-base font-semibold">
              Campaign replies
            </Label>
          </CardTitle>
          <CardDescription>
            {!on ? "Off. No campaign answers comments." : `On. Running campaigns answer comments with a DM.${canManage ? " Turn this off to stop all of them at once." : ""}`}
          </CardDescription>
        </div>
        {canManage ? (
          <span className="flex min-h-11 shrink-0 items-center">
            <Switch
              id="instagram-campaigns"
              className="relative after:absolute after:-inset-2.5"
              checked={turn.isPending ? turn.variables : on}
              disabled={turn.isPending}
              onCheckedChange={(next) => turn.mutate(next)}
            />
          </span>
        ) : (
          <span className="shrink-0 text-sm font-medium">{on ? "On" : "Off"}</span>
        )}
      </CardHeader>
    </Card>
  );
}

function RepliesOff({ running, canManage }: { running: number; canManage: boolean }) {
  const turn = useRepliesSwitch();
  return (
    <Notice
      title="Comments are not answered: campaign replies are off"
      action={
        canManage ? (
          <Button size="sm" variant="secondary" className="max-sm:h-11" disabled={turn.isPending} onClick={() => turn.mutate(true)}>
            {turn.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
            Turn on
          </Button>
        ) : null
      }
    >
      <p>
        {running === 1 ? "1 campaign is active, but it sends" : `${running} campaigns are active, but they send`} no DM.{canManage ? "" : " Ask an owner or admin to turn replies on."}
      </p>
    </Notice>
  );
}

const STORE_TEXT = {
  unpublished: "Your Mini Store is not published. Customers buy there, so no DM goes out until you publish it.",
  no_products: "Your Mini Store has no visible products, so no DM goes out.",
};

/** What stops every campaign. A lost login is shown above the tabs. */
function Problems({ view, connection, list, canManage }: { view: InstagramView; connection: InstagramConnection; list: CampaignListView | undefined; canManage: boolean }) {
  const canPay = meCan(useMe().data, "org.billing");
  const running = (list?.campaigns ?? []).filter((campaign) => campaign.current && statusNow(campaign) === "active").length;
  const store = view.storeProblem;
  return (
    <>
      {running && !connection.commentsOn ? <RepliesOff running={running} canManage={canManage} /> : null}
      {connection.pauseReason === "plan" ? (
        <Notice title="Campaigns are stopped: your PostBus plan has ended" action={canPay ? fixLink("/dashboard/billing#plans", "Choose a plan") : null}>
          <p>Comments get no DM until a plan is active.{canPay ? "" : " Ask the owner of this workspace."}</p>
        </Notice>
      ) : null}
      {store ? (
        <Notice title="Campaigns cannot send products right now" action={canManage ? fixLink(STORE_FIX[store].href, STORE_FIX[store].label) : null}>
          <p>{STORE_TEXT[store]}</p>
        </Notice>
      ) : null}
      {running && connection.commentsOn && list?.repliesWaitUntil ? (
        <Notice title={`DMs are waiting until ${indiaTime(list.repliesWaitUntil)}`}>
          <p>Instagram allows only so many DMs in an hour. The waiting ones go out after that, up to 7 days after the comment.</p>
        </Notice>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- the list

const COLUMNS: Array<{ label: string; value: (row: CampaignRow) => ReactNode }> = [
  { label: "Posts", value: ({ posts }) => (posts === "all" ? "All" : formatNumber(posts.length)) },
  {
    label: "DMs",
    value: ({ dmed, notConfirmed }) => (
      <>
        {formatNumber(dmed)}
        {notConfirmed ? <span className="block text-xs font-normal text-muted">{formatNumber(notConfirmed)} not confirmed</span> : null}
      </>
    ),
  },
  { label: "Taps", value: ({ tapped }) => formatNumber(tapped) },
  { label: "Orders", value: ({ orders }) => formatNumber(orders) },
  { label: "Sales", value: ({ sales }) => formatCurrency(Math.round(sales)).replace(/\.00$/, "") },
];

/** A table. On a phone each row is a card with its own labels. */
function CampaignTable({ campaigns, onOpen }: { campaigns: CampaignRow[]; onOpen: (id: string) => void }) {
  return (
    <Card className="overflow-hidden">
      <table className="w-full text-sm max-lg:block">
        <thead className="border-b border-border text-xs text-muted max-lg:sr-only">
          <tr>
            <th scope="col" className="px-4 py-3 text-left font-medium">Name</th>
            <th scope="col" className="px-4 py-3 text-left font-medium">Status</th>
            {COLUMNS.map(({ label }) => (
              <th key={label} scope="col" className="px-4 py-3 text-right font-medium">{label}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border max-lg:block">
          {campaigns.map((campaign) => {
            const warning = productWarning(campaign);
            return (
              <tr key={campaign.id} className="relative transition-colors hover:bg-surface-soft max-lg:grid max-lg:grid-cols-3 max-lg:gap-x-3 max-lg:gap-y-2 max-lg:p-4">
                <td className="align-top max-lg:col-span-3 lg:w-2/5 lg:px-4 lg:py-3">
                  <button
                    type="button"
                    dir="auto"
                    onClick={() => onOpen(campaign.id)}
                    className="text-left font-medium text-ink [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-brand"
                  >
                    {campaign.name}
                  </button>
                  <span className="block text-xs text-muted">{whenText(campaign)}</span>
                  {campaign.current ? null : <Badge className="mt-1.5">Earlier Instagram account</Badge>}
                  {warning ? <span className="mt-1.5 block text-xs text-amber-800 [overflow-wrap:anywhere] dark:text-amber-200">{warning}</span> : null}
                </td>
                <td className="align-top max-lg:col-span-3 lg:px-4 lg:py-3">
                  <CampaignStatusBadge status={statusNow(campaign)} />
                </td>
                {COLUMNS.map(({ label, value }) => (
                  <td key={label} className="align-top font-medium tabular-nums text-ink lg:px-4 lg:py-3 lg:text-right">
                    <span className="block text-xs font-normal text-muted lg:hidden">{label}</span>
                    {value(campaign)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

function CampaignList({
  view,
  connection,
  canManage,
  onOpen,
}: {
  view: InstagramView;
  connection: InstagramConnection;
  canManage: boolean;
  onOpen: (id: string) => void;
}) {
  const [archived, setArchived] = useState(false);
  const open = useCampaigns(false);
  const old = useCampaigns(true, archived);
  const list = archived ? old : open;
  const campaigns = list.data?.campaigns;
  const live = connection.status !== "DISCONNECTED";
  const create = canManage && live ? (
    <Button onClick={() => onOpen(NEW_CAMPAIGN)}>
      <Plus aria-hidden />
      New campaign
    </Button>
  ) : null;
  return (
    <div className="space-y-6">
      {live ? <RepliesSwitch on={connection.commentsOn} canManage={canManage} /> : null}
      {live ? <Problems view={view} connection={connection} list={open.data} canManage={canManage} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Show campaigns" className="flex gap-1.5">
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={archived === value}
              onClick={() => setArchived(value)}
              className={cn(
                "min-h-11 rounded-lg border border-border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:min-h-9",
                archived === value ? "border-transparent bg-ink text-background" : "text-muted hover:bg-surface-soft hover:text-foreground"
              )}
            >
              {value ? "Archived" : "Campaigns"}
            </button>
          ))}
        </div>
        {campaigns?.length || archived ? create : null}
      </div>
      {list.isPending ? (
        <div aria-busy="true" className="space-y-3">
          <span className="sr-only" role="status">Loading campaigns</span>
          {[1, 2, 3].map((key) => (
            <Skeleton key={key} className="h-20" />
          ))}
        </div>
      ) : !campaigns ? (
        <Card>
          <LoadError what="Your campaigns" onRetry={() => void list.refetch()} />
        </Card>
      ) : !campaigns.length ? (
        archived ? (
          <p className="rounded-2xl border border-border bg-card p-6 text-sm text-muted">No archived campaigns.</p>
        ) : (
          <EmptyState
            icon={Megaphone}
            title="No campaigns yet"
            description="Choose posts or reels and up to 3 products. Everyone who comments gets a DM with your products and a link to buy. Campaign DMs are free."
            action={create}
          />
        )
      ) : (
        <div className="space-y-2">
          {list.isError ? <NotRefreshing what="This list" /> : null}
          <CampaignTable campaigns={campaigns} onOpen={onOpen} />
          <p className="text-xs text-muted">Since each campaign began. DMs and taps count people. Orders and sales are an estimate: orders placed in the same browser within 7 days of a tap.</p>
        </div>
      )}
      <GoodToKnow />
    </div>
  );
}

// ---------------------------------------------------------------- the tab

export function Campaigns({
  view,
  connection,
  canManage,
  campaignId,
  onOpen,
  guard,
}: {
  view: InstagramView;
  connection: InstagramConnection;
  canManage: boolean;
  /** From the address: an id, "new", or null for the list. */
  campaignId: string | null;
  onOpen: (id: string | null, how: "push" | "replace") => void;
  guard: LeaveGuard;
}) {
  // The editor needs the others too, to warn about the same post.
  const list = useCampaigns(false);
  /** Got its id while it was open. The editor stays the same one, with what is typed in it. */
  const [created, setCreated] = useState<string | null>(null);
  if (!campaignId) return <CampaignList view={view} connection={connection} canManage={canManage} onOpen={(id) => onOpen(id, "push")} />;
  return (
    <CampaignEditor
      key={campaignId === created ? NEW_CAMPAIGN : campaignId}
      campaignId={campaignId}
      connection={connection}
      canManage={canManage}
      campaigns={list.data?.campaigns ?? []}
      guard={guard}
      onBack={() => onOpen(null, "replace")}
      onCreated={(id) => {
        setCreated(id);
        onOpen(id, "replace");
      }}
    />
  );
}
