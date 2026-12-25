"use client";

import { useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Megaphone, Plus } from "lucide-react";
import { CampaignEditor, NEW_CAMPAIGN } from "@/components/instagram/campaign-editor";
import { CAMPAIGNS, CAMPAIGNS_KEY, CampaignStatusBadge, GoodToKnow, productWarning, failedText, statusNow, whatStopsDms, whenText } from "@/components/instagram/campaign-parts";
import { CampaignProblems, useRepliesSwitch } from "@/components/instagram/campaign-notices";
import { Defined } from "@/components/instagram/defined";
import type { LeaveGuard } from "@/components/instagram/leave-guard";
import { MEANING, rupees } from "@/components/instagram/results";
import { LoadError, NotRefreshing, type InstagramConnection } from "@/components/instagram/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { formatNumber } from "@/lib/format";
import { ApiError, api } from "@/lib/hooks/use-api";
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

// ---------------------------------------------------------------- the switch

const NEVER_LATER = "Comments made while it is off are never answered.";

function RepliesSwitch({ on, until, canManage }: { on: boolean; /** What keeps every DM back while it is on. */ until: string | null; canManage: boolean }) {
  const turn = useRepliesSwitch();
  const doing = until ? `On, but no DM goes out until ${until}.` : "On. Running campaigns answer comments with a DM.";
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
            {!on ? `Off. No campaign answers comments. ${NEVER_LATER}` : `${doing}${canManage ? ` Turn this off to stop all campaigns at once. ${NEVER_LATER}` : ""}`}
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

// ---------------------------------------------------------------- the list

const COLUMNS: Array<{ label: string; meaning?: string; value: (row: CampaignRow) => ReactNode }> = [
  { label: "Posts", value: ({ posts }) => (posts === "all" ? "All" : formatNumber(posts.length)) },
  {
    label: "DMed",
    meaning: MEANING.dmed,
    value: ({ dmed, notConfirmed }) => (
      <>
        {formatNumber(dmed)}
        {notConfirmed ? <span className="block text-xs font-normal text-muted">{formatNumber(notConfirmed)} not confirmed</span> : null}
      </>
    ),
  },
  { label: "Tapped", meaning: MEANING.tapped, value: ({ tapped }) => formatNumber(tapped) },
  { label: "Orders", meaning: MEANING.peopleOrders, value: ({ orders }) => formatNumber(orders) },
  { label: "Sales", meaning: MEANING.peopleSales, value: ({ sales }) => rupees(sales) },
];

/** A table. On a phone each row is a card with its own labels. */
function CampaignTable({ campaigns, onOpen }: { campaigns: CampaignRow[]; onOpen: (id: string) => void }) {
  return (
    <Card className="overflow-hidden">
      <table className="w-full text-sm max-lg:block">
        <thead className="border-b border-border text-xs text-muted max-lg:hidden">
          <tr>
            <th scope="col" className="px-4 py-3 text-left font-medium">Name</th>
            <th scope="col" className="px-4 py-3 text-left font-medium">Status</th>
            {COLUMNS.map(({ label, meaning }) => (
              <th key={label} scope="col" className="px-4 py-3 text-right font-medium">{meaning ? <Defined label={label} meaning={meaning} /> : label}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border max-lg:block">
          {campaigns.map((campaign) => {
            const failed = failedText(campaign);
            const warnings = [productWarning(campaign), failed && (campaign.current ? `${failed} Open the campaign to see what to do.` : failed)].filter((text) => text !== null);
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
                  {warnings.map((text) => (
                    <span key={text} className="mt-1.5 block text-xs text-amber-800 [overflow-wrap:anywhere] dark:text-amber-200">{text}</span>
                  ))}
                </td>
                <td className="align-top max-lg:col-span-3 lg:px-4 lg:py-3">
                  <CampaignStatusBadge status={statusNow(campaign)} />
                </td>
                {COLUMNS.map(({ label, meaning, value }) => (
                  <td key={label} className="align-top font-medium tabular-nums text-ink lg:px-4 lg:py-3 lg:text-right">
                    <span className="block text-xs font-normal text-muted lg:hidden">{meaning ? <Defined label={label} meaning={meaning} /> : label}</span>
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
  const running = (open.data?.campaigns ?? []).filter((campaign) => campaign.current && statusNow(campaign) === "active").length;
  const create = canManage && live ? (
    <Button onClick={() => onOpen(NEW_CAMPAIGN)}>
      <Plus aria-hidden />
      New campaign
    </Button>
  ) : null;
  return (
    <div className="space-y-6">
      {live ? <RepliesSwitch on={connection.commentsOn} until={whatStopsDms(view)} canManage={canManage} /> : null}
      {live ? (
        <CampaignProblems
          view={view}
          repliesOff={running ? `${running === 1 ? "1 campaign is active, but it sends" : `${running} campaigns are active, but they send`} no DM.` : null}
          waitUntil={running ? (open.data?.repliesWaitUntil ?? null) : null}
          canManage={canManage}
        />
      ) : null}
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
          <p className="text-xs text-muted">Since each campaign began. DMed and Tapped count people. Orders and sales are an estimate: orders placed in the same browser within 7 days of a tap.</p>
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
  editing,
  onOpen,
  guard,
}: {
  view: InstagramView;
  connection: InstagramConnection;
  canManage: boolean;
  /** From the address: an id, "new", or null for the list. */
  campaignId: string | null;
  /** From the address: a launched campaign opens in the editor. */
  editing: boolean;
  onOpen: (id: string | null, how: "push" | "replace", editing?: boolean) => void;
  guard: LeaveGuard;
}) {
  // The editor needs the others too, to warn about the same post.
  const list = useCampaigns(false);
  /** The editor stays the same one, with what is typed in it, when its campaign gets an id or is saved as a new one (`next`). */
  const [visit, setVisit] = useState({ id: campaignId, next: null as string | null, key: 0 });
  if (visit.id !== campaignId) setVisit({ id: campaignId, next: null, key: campaignId === visit.next ? visit.key : visit.key + 1 });
  /** The campaign whose editor was opened with Edit, so that its page is one step back in the browser. */
  const pageBehind = useRef<string | null>(null);
  const edit = (on: boolean) => {
    if (!on && editing && pageBehind.current === campaignId) window.history.back();
    else onOpen(campaignId, on ? "push" : "replace", on);
    pageBehind.current = on ? campaignId : null;
  };
  if (!campaignId) return <CampaignList view={view} connection={connection} canManage={canManage} onOpen={(id) => onOpen(id, "push")} />;
  return (
    <CampaignEditor
      key={visit.key}
      campaignId={campaignId}
      view={view}
      waitUntil={list.data?.repliesWaitUntil ?? null}
      connection={connection}
      canManage={canManage}
      campaigns={list.data?.campaigns ?? []}
      guard={guard}
      editing={editing}
      onEdit={edit}
      onBack={() => onOpen(null, "replace")}
      onCreated={(id) => {
        setVisit((now) => ({ ...now, next: id }));
        onOpen(id, "replace");
      }}
    />
  );
}
