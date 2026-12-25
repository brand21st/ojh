"use client";

import { useMutation, keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChartNoAxesColumn, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CampaignStatusBadge, statusNow } from "@/components/instagram/campaign-parts";
import {
  DATE_COLUMNS,
  EARNED_COLUMNS,
  ESTIMATE,
  Figure,
  Figures,
  HowToShare,
  InstagramNumbers,
  MEANING,
  Offline,
  PostName,
  Pressed,
  REPORT_QUERY,
  ResultTable,
  Section,
  Stale,
  TOTAL_COLUMNS,
  figureText,
  productName,
} from "@/components/instagram/results";
import { LoadError, NotRefreshing, errorText, type InstagramConnection } from "@/components/instagram/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import type { AnalyticsView } from "@/lib/api/v1/instagram";
import { formatNumber } from "@/lib/format";
import { ApiError, api } from "@/lib/hooks/use-api";

export const DAYS = ["7", "30", "90"] as const;
export type Days = (typeof DAYS)[number];
export const toDays = (value: string | null): Days => DAYS.find((days) => days === value) ?? "30";

const ANALYTICS = "/api/v1/instagram/analytics";

/** Saves the file only when it is one: an error or a login page must not end up in the seller's downloads. */
async function downloadCsv(days: Days) {
  const response = await fetch(`${ANALYTICS}/export?days=${days}`, { credentials: "same-origin" });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) {
    const failure = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new ApiError(failure?.message || "The file could not be made. Try again in a minute.", response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "instagram-results.csv";
  document.body.append(link);
  link.click();
  link.remove();
  // A phone may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function DownloadButton({ days }: { days: Days }) {
  const download = useMutation({ mutationFn: () => downloadCsv(days), onError: (error) => toast.error(errorText(error)) });
  return (
    <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" disabled={download.isPending} onClick={() => download.mutate()}>
      {download.isPending ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />}
      Download CSV
    </Button>
  );
}

function Results({ report, howToShare, onOpenCampaign }: { report: AnalyticsView; howToShare: boolean | null; onOpenCampaign: (id: string) => void }) {
  const { days, now, before, bySource, campaigns, posts, products, ai } = report;
  const nothing = !campaigns.length && !products.length && !Object.values(now).some(Boolean) && !ai.replies && !ai.handedOver;
  return (
    <>
      <Section title="All of Instagram" text={`What happened in the last ${days} days.`}>
        <Figures now={now} before={before} />
        <p className="text-xs text-muted">
          {Object.values(before).some(Boolean) ? `Compared with the ${days} days before, up to the same time of day. ` : null}
          {ESTIMATE}
        </p>
      </Section>
      {nothing ? (
        <EmptyState
          icon={ChartNoAxesColumn}
          title="Nothing from Instagram in this period"
          description="Numbers appear here when customers write to you, comment on a campaign's post or tap Buy now."
        />
      ) : (
        <>
          <Section title="Campaigns and ordinary chats" text="Where the numbers of this period come from.">
            <ResultTable
              label="Campaigns and ordinary chats"
              first="From"
              rows={[
                { name: "Campaigns", ...bySource.campaigns },
                { name: "Ordinary chats", ...bySource.chats },
              ]}
              rowKey={({ name }) => name}
              lead={({ name }) => <span className="font-medium text-ink">{name}</span>}
              columns={TOTAL_COLUMNS}
            />
          </Section>
          {campaigns.length ? (
            <Section title="Best campaigns" text="What happened in this period. A campaign's own page follows the people it messaged, so its numbers can differ.">
              <ResultTable
                label="Best campaigns"
                first="Campaign"
                rows={campaigns}
                rowKey={({ id }) => id}
                lead={(campaign) => (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <button
                      type="button"
                      dir="auto"
                      onClick={() => onOpenCampaign(campaign.id)}
                      className="text-left font-medium text-ink underline-offset-2 [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11"
                    >
                      {campaign.name}
                    </button>
                    <CampaignStatusBadge status={statusNow(campaign)} />
                  </div>
                )}
                columns={DATE_COLUMNS}
              />
            </Section>
          ) : null}
          {posts.length ? (
            <Section title="Posts" text="What campaigns brought in this period, by post.">
              <ResultTable label="Posts" first="Post" rows={posts} rowKey={({ id }) => id} lead={(post) => <PostName post={post} />} columns={DATE_COLUMNS} />
            </Section>
          ) : null}
          {products.length ? (
            <Section title="Products" text="What happened in this period, by the product whose link was tapped. An order can hold other products too.">
              <ResultTable label="Products" first="Product" rows={products} rowKey={({ id }) => id ?? "deleted"} lead={productName} columns={EARNED_COLUMNS} />
            </Section>
          ) : null}
          <Section title="Who answered" text="What happened in this period.">
            <dl className="grid grid-cols-2 gap-3">
              <Figure label="AI replies" meaning={MEANING.aiReplies}>
                <dd className={figureText}>{formatNumber(ai.replies)}</dd>
              </Figure>
              <Figure label="Handed to you" meaning={MEANING.handedOver}>
                <dd className={figureText}>{formatNumber(ai.handedOver)}</dd>
              </Figure>
            </dl>
          </Section>
          <InstagramNumbers posts={posts} onlyActive howToShare={howToShare === null ? null : <HowToShare canManage={howToShare} />} />
        </>
      )}
    </>
  );
}

/** Everything that Instagram brought in the last days. All of it by date; a campaign's own page has the people steps. */
export function Analytics({
  connection,
  canManage,
  days,
  onDays,
  onOpenCampaign,
}: {
  connection: InstagramConnection;
  canManage: boolean;
  days: Days;
  onDays: (days: Days) => void;
  onOpenCampaign: (id: string) => void;
}) {
  const query = useQuery({
    ...REPORT_QUERY,
    queryKey: ["instagram", "analytics", days],
    queryFn: () => api<AnalyticsView>(`${ANALYTICS}?days=${days}`),
    placeholderData: keepPreviousData,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
  const offline = query.fetchStatus === "paused";
  const askToShare = connection.status !== "DISCONNECTED" && !connection.insightsAllowed;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Period" className="flex gap-1.5">
          {DAYS.map((value) => (
            <Pressed key={value} pressed={days === value} onClick={() => onDays(value)}>
              {value} days
            </Pressed>
          ))}
        </div>
        <DownloadButton days={days} />
      </div>
      {query.data ? (
        <Stale stale={query.isPlaceholderData && !offline}>
          {offline ? <Offline what="Your numbers" earlier /> : query.isError ? <NotRefreshing what="This page" /> : null}
          <Results report={query.data} howToShare={askToShare ? canManage : null} onOpenCampaign={onOpenCampaign} />
        </Stale>
      ) : offline ? (
        <Offline what="Your numbers" earlier={false} />
      ) : query.isError ? (
        <Card>
          <LoadError what="Your numbers" onRetry={() => void query.refetch()} />
        </Card>
      ) : (
        <div aria-busy="true" className="space-y-6">
          <span className="sr-only" role="status">Loading your numbers</span>
          <Skeleton className="h-48" />
          <Skeleton className="h-64" />
        </div>
      )}
    </div>
  );
}
