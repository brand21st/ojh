"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { indiaTime } from "@/components/instagram/india-time";
import { Confirm, ConnectButton, INSTAGRAM_QUERY, Notice, errorText, putInCache } from "@/components/instagram/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { api } from "@/lib/hooks/use-api";
import type { CampaignDetail, CampaignRow } from "@/modules/instagram/campaign-dashboard";
import { campaignStatus, type CampaignStatus } from "@/modules/instagram/campaign-rules";

/** What the list, the editor and the read-only view of a campaign share. */

export const CAMPAIGNS_KEY = ["instagram", "campaigns"];
export const campaignKey = (id: string) => ["instagram", "campaign", id];
export const CAMPAIGNS = "/api/v1/instagram/campaigns";

/** The fresh campaign goes in the cache, and the lists are read again. */
export async function keepCampaign(queryClient: QueryClient, campaign: CampaignDetail) {
  await putInCache(queryClient, campaignKey(campaign.id), campaign);
  void queryClient.invalidateQueries({ queryKey: CAMPAIGNS_KEY });
}

const STATUS: Record<CampaignStatus, { label: string; variant: "default" | "success" | "warning" | "outline" }> = {
  draft: { label: "Draft", variant: "outline" },
  scheduled: { label: "Scheduled", variant: "default" },
  active: { label: "Active", variant: "success" },
  paused: { label: "Paused", variant: "warning" },
  ended: { label: "Ended", variant: "default" },
  archived: { label: "Archived", variant: "outline" },
};

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  return <Badge variant={STATUS[status].variant}>{STATUS[status].label}</Badge>;
}

type Dates = Pick<CampaignRow, "launchedAt" | "startsAt" | "endsAt" | "pausedAt" | "archivedAt">;

/** As it is at this moment: a campaign starts and ends without a request. */
export const statusNow = (campaign: Dates) => campaignStatus(campaign, new Date());

/** A later start counts, but never one from before the launch. */
const startOf = ({ launchedAt, startsAt }: Dates & { launchedAt: string }) => (startsAt && Date.parse(startsAt) > Date.parse(launchedAt) ? startsAt : launchedAt);

/** Also true for one that is paused or over. */
export const hasStarted = ({ launchedAt, ...campaign }: Dates) => launchedAt !== null && Date.parse(startOf({ launchedAt, ...campaign })) <= Date.now();

/** When it started, starts or ended. */
export function whenText(campaign: Dates): string {
  const { launchedAt, endsAt } = campaign;
  const status = statusNow(campaign);
  if (status === "draft" || !launchedAt) return "Not launched yet";
  if (status === "ended" && endsAt) return `Ended ${indiaTime(endsAt)}`;
  if (status === "archived") return `Archived ${indiaTime(campaign.archivedAt!)}`;
  return `${hasStarted(campaign) ? "Since" : "Starts"} ${indiaTime(startOf({ ...campaign, launchedAt }))}${endsAt ? `, ends ${indiaTime(endsAt)}` : ""}`;
}

/** Why some or all comments of this campaign get no products. Null when nothing is wrong. */
export function productWarning({ products, noProducts, ...campaign }: CampaignRow): string | null {
  if (["ended", "archived"].includes(statusNow(campaign))) return null;
  const { count, lastAt } = noProducts;
  const past = count && lastAt ? `No product available: ${count === 1 ? "1 comment" : `${count} comments`} got no DM in the last 7 days, the last on ${indiaTime(lastAt)}.` : null;
  const names = products?.notForSale ?? [];
  const none = products !== null && names.length === products.total;
  const now = !names.length
    ? null
    : none
      ? `${names.join(", ")} cannot be bought now, so no DM goes out.`
      : `${names.join(", ")} cannot be bought now and ${names.length === 1 ? "is" : "are"} left out of the DM.`;
  if (!past && !now) return null;
  // Everything can be bought again: nothing is left to do.
  const todo = names.length || !products ? "Choose another product or refill stock." : "All products can be bought again now.";
  return [past, now, todo].filter(Boolean).join(" ");
}

/** DMs that surely did not go out. Null when there are none. */
export function failedText({ failed: { count, lastAt }, ...campaign }: CampaignRow): string | null {
  if (!count || ["ended", "archived"].includes(statusNow(campaign))) return null;
  const [dms, them] = count === 1 ? ["1 DM", "it"] : [`${count} DMs`, "them"];
  return `${dms} did not go out in the last 7 days${lastAt ? `, the last on ${indiaTime(lastAt)}` : ""}. Instagram refused ${them}, or sending ${them} failed.`;
}

/** What keeps every DM back while campaign replies are on, as the end of "No DM goes out until ...". Null when nothing does. */
export function whatStopsDms({ connection, storeProblem }: InstagramView): string | null {
  if (connection?.status !== "CONNECTED") return "Instagram is connected again";
  if (connection.pauseReason === "plan") return "your PostBus plan is active";
  return storeProblem ? "customers can buy in your Mini Store" : null;
}

// ---------------------------------------------------------------- the top of one campaign

export function TopBar({
  campaign,
  title = "New campaign",
  notConfirmed = false,
  back = "All campaigns",
  onBack,
  children,
}: {
  campaign: CampaignDetail | null;
  title?: string;
  /** It may have been launched since `campaign` was read. */
  notConfirmed?: boolean;
  /** Where `onBack` leads. */
  back?: string;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:min-h-0"
      >
        <ArrowLeft aria-hidden className="size-4" />
        {back}
      </button>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 dir="auto" className="text-lg font-semibold text-ink [overflow-wrap:anywhere]">{campaign?.name ?? title}</h2>
            {notConfirmed ? <Badge variant="warning">Launch not confirmed</Badge> : campaign ? <CampaignStatusBadge status={statusNow(campaign)} /> : null}
          </div>
          {campaign ? <p className="text-xs text-muted">{notConfirmed ? "It may be running already" : whenText(campaign)}</p> : null}
        </div>
        {children ? <div className="flex shrink-0 flex-wrap gap-2">{children}</div> : null}
      </div>
    </div>
  );
}

/** What went wrong with single comments of this campaign, on its page and in its editor. */
export function CampaignWarnings({ row, canManage }: { row: CampaignRow; canManage: boolean }) {
  const products = productWarning(row);
  const failed = failedText(row);
  return (
    <>
      {products ? (
        <Notice title="Check the products">
          <p className="[overflow-wrap:anywhere]">{products}</p>
        </Notice>
      ) : null}
      {failed ? (
        <Notice title="Some DMs did not go out" action={canManage && row.current ? <ConnectButton label="Reconnect" /> : null}>
          <p>
            {failed}
            {/* Connecting again does not help a campaign of an earlier account. */}
            {row.current ? ` ${canManage ? "Reconnect" : "Ask an owner or admin to reconnect Instagram"} and leave every permission on. If it happens again, ask PostBus for help.` : null}
          </p>
        </Notice>
      ) : null}
    </>
  );
}

/** Once on a screen. */
export function GoodToKnow() {
  return (
    <div className="space-y-2 text-xs text-muted">
      <p className="font-medium text-foreground">Good to know</p>
      <ul className="list-disc space-y-1 pl-4">
        <li>Comments made before you launch are not answered.</li>
        <li>Your Instagram account must be public.</li>
        <li>People who do not follow you find the DM in their message requests.</li>
        <li>A person gets one DM per post in 24 hours.</li>
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- pause, end and the rest

type Action = "pause" | "resume" | "end" | "archive" | "delete";

const DONE: Record<Action, string> = {
  pause: "Campaign paused. Comments made during a pause are not answered later.",
  resume: "Campaign resumed.",
  end: "Campaign ended.",
  archive: "Campaign archived.",
  delete: "Draft deleted.",
};

const QUESTIONS = {
  end: { title: "End", text: "No more DMs go out, also not for comments that are still waiting. This cannot be undone. Its numbers stay.", action: "End campaign" },
  archive: { title: "Archive", text: "It stops answering comments and moves to Archived. This cannot be undone. Its DMs and orders stay counted.", action: "Archive campaign" },
  delete: { title: "Delete", text: "The draft is deleted. This cannot be undone.", action: "Delete draft" },
};

/** What can be done with a campaign besides changing it. One of an earlier account can only be ended or archived. */
function actionsFor(status: CampaignStatus, current: boolean): Action[] {
  if (status === "archived") return [];
  if (status === "ended") return ["archive"];
  if (status === "draft") return current ? ["delete"] : ["archive"];
  return [...(current ? [status === "paused" ? ("resume" as const) : ("pause" as const)] : []), "end", "archive"];
}

/** Said after Resume. "Running again" only when a comment made now would get a DM. */
function resumed(campaign: CampaignDetail, view: InstagramView | undefined) {
  if (view?.connection?.commentsOn === false) return "Campaign resumed, but campaign replies are off, so it sends no DM.";
  const { products, chosenProducts } = campaign;
  const canBuy = products.mode === "ai" || chosenProducts?.some(({ state }) => state === "for_sale");
  return view && !whatStopsDms(view) && statusNow(campaign) === "active" && canBuy ? "Campaign running again." : DONE.resume;
}

const LABELS: Record<Action, string> = { pause: "Pause", resume: "Resume", end: "End", archive: "Archive", delete: "Delete draft" };

export function CampaignActions({
  campaign,
  unsaved = false,
  offered = false,
  onDeleted,
  onOver,
}: {
  campaign: CampaignDetail;
  unsaved?: boolean;
  /** Text from an earlier visit is still offered. It is lost only with the draft. */
  offered?: boolean;
  onDeleted: () => void;
  /** The seller ended or archived it here. */
  onOver?: () => void;
}) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<keyof typeof QUESTIONS | null>(null);
  const run = useMutation({
    mutationFn: async (action: Action) => {
      const path = `${CAMPAIGNS}/${campaign.id}`;
      if (action !== "delete") return api<CampaignDetail>(`${path}/${action}`, { method: "POST" });
      await api(path, { method: "DELETE" });
      return null;
    },
    onSuccess: async (fresh, action) => {
      setAsking(null);
      toast.success(fresh && action === "resume" ? resumed(fresh, queryClient.getQueryData<InstagramView>(INSTAGRAM_QUERY.queryKey)) : DONE[action]);
      if (fresh) {
        await keepCampaign(queryClient, fresh);
        if (action === "end" || action === "archive") onOver?.();
        return;
      }
      void queryClient.invalidateQueries({ queryKey: CAMPAIGNS_KEY });
      onDeleted();
    },
    onError: (error) => {
      setAsking(null);
      toast.error(errorText(error));
      // It may have been done all the same, or someone else changed the campaign.
      void queryClient.invalidateQueries({ queryKey: campaignKey(campaign.id) });
      void queryClient.invalidateQueries({ queryKey: CAMPAIGNS_KEY });
      void queryClient.invalidateQueries({ queryKey: INSTAGRAM_QUERY.queryKey, exact: true });
    },
  });
  const question = asking && QUESTIONS[asking];
  return (
    <>
      {actionsFor(statusNow(campaign), campaign.current).map((action) => (
        <Button
          key={action}
          type="button"
          variant="secondary"
          size="sm"
          className="max-sm:h-11"
          disabled={run.isPending}
          onClick={() => (action in QUESTIONS ? setAsking(action as keyof typeof QUESTIONS) : run.mutate(action))}
        >
          {LABELS[action]}
        </Button>
      ))}
      {question ? (
        <Confirm
          title={`${question.title} “${campaign.name}”?`}
          text={`${question.text}${unsaved || (offered && asking === "delete") ? " Your unsaved changes are lost." : ""}`}
          action={question.action}
          busy={run.isPending}
          onClose={() => setAsking(null)}
          onConfirm={() => (run.isPending ? null : run.mutate(asking))}
        />
      ) : null}
    </>
  );
}
