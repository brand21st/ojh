"use client";

import { useState, type FormEvent } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CAMPAIGNS, hasStarted } from "@/components/instagram/campaign-parts";
import { DayChart } from "@/components/instagram/day-chart";
import { FunnelSteps } from "@/components/instagram/funnel";
import { dateText, indiaToday } from "@/components/instagram/india-time";
import {
  COUNTED,
  ESTIMATE,
  Figure,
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
  figureText,
  productName,
  rupees,
  type Column,
} from "@/components/instagram/results";
import { LoadError, NotRefreshing, type InstagramConnection } from "@/components/instagram/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatNumber } from "@/lib/format";
import { ApiError, api, toSearchParams } from "@/lib/hooks/use-api";
import type { CampaignReport as Report, Funnel, PostResult, ProductResult } from "@/modules/instagram/analytics";
import type { CampaignDetail } from "@/modules/instagram/campaign-dashboard";

type Range = { from: string; to: string };
const MAX_DAYS = 366;

/** What is wrong with the dates, in words. The server checks the same, but lets the last day be after today and then stops at today. */
export function rangeProblem({ from, to }: Range): string | null {
  if (!from || !to) return "Choose the first and the last day.";
  if (from > to) return "The first day must not be after the last day.";
  if (to > indiaToday()) return "The last day must not be after today.";
  if ((Date.parse(to) - Date.parse(from)) / (24 * 60 * 60_000) >= MAX_DAYS) return `Choose at most ${MAX_DAYS} days.`;
  return null;
}

/** Null is the whole campaign. */
function Period({ range, onChange }: { range: Range | null; onChange: (range: Range | null) => void }) {
  const [typed, setTyped] = useState<Range>({ from: "", to: "" });
  const [problem, setProblem] = useState<string | null>(null);
  const choose = () => {
    if (range) return;
    const last = { from: indiaToday(29), to: indiaToday() };
    setTyped(last);
    setProblem(null);
    onChange(last);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const wrong = rangeProblem(typed);
    setProblem(wrong);
    if (!wrong) onChange(typed);
  };
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Period" className="flex flex-wrap gap-1.5">
        <Pressed pressed={!range} onClick={() => onChange(null)}>Whole campaign</Pressed>
        <Pressed pressed={range !== null} onClick={choose}>Choose dates</Pressed>
      </div>
      {range ? (
        <form onSubmit={submit} noValidate className="space-y-2">
          <div className="grid grid-cols-2 items-end gap-3 sm:flex">
            {(["from", "to"] as const).map((side) => (
              <div key={side} className="min-w-0 space-y-1.5">
                <Label htmlFor={`report-${side}`}>{side === "from" ? "First day" : "Last day"}</Label>
                <Input
                  id={`report-${side}`}
                  type="date"
                  max={indiaToday()}
                  value={typed[side]}
                  aria-invalid={Boolean(problem) || undefined}
                  aria-describedby={problem ? "report-problem" : undefined}
                  onChange={(event) => setTyped((now) => ({ ...now, [side]: event.target.value }))}
                />
              </div>
            ))}
            <Button type="submit" variant="secondary" className="max-sm:col-span-2">Show</Button>
          </div>
          {problem ? <p id="report-problem" role="alert" className="text-sm text-error dark:text-red-400">{problem}</p> : null}
          <p className="text-xs text-muted">India time. At most {MAX_DAYS} days.</p>
        </form>
      ) : null}
    </div>
  );
}

/** People steps. */
const POST_COLUMNS: Column<PostResult & Funnel>[] = [
  { label: "DMed", meaning: MEANING.dmedPost, value: ({ dmed }) => formatNumber(dmed) },
  { label: "Answered", meaning: MEANING.answered, value: ({ answered }) => formatNumber(answered) },
  { label: "Tapped", meaning: MEANING.tapped, value: ({ tapped }) => formatNumber(tapped) },
  { label: "Ordered", meaning: MEANING.ordered, value: ({ ordered }) => formatNumber(ordered) },
  { label: "Orders", meaning: MEANING.peopleOrders, value: ({ orders }) => formatNumber(orders) },
  { label: "Sales", meaning: MEANING.peopleSales, value: ({ sales }) => rupees(sales) },
];
const PRODUCT_COLUMNS: Column<ProductResult>[] = [
  { label: "Taps", meaning: "Links to this product that these people opened. This counts links, not people.", value: ({ taps }) => formatNumber(taps) },
  { label: "Orders", meaning: `Orders that these people placed after a tap on a link to this product. ${COUNTED}`, value: ({ orders }) => formatNumber(orders) },
  { label: "Sales", meaning: `The full amount of the orders placed after a tap on a link to this product, with the other products in them. ${COUNTED}`, value: ({ sales }) => rupees(sales) },
];

/** `range` is what the report is about, which can differ from what is chosen while another one loads. */
function Results({ report, range, howToShare }: { report: Report; range: Range | null; howToShare: boolean | null }) {
  const { funnel, days, posts, products } = report;
  const anyone = funnel.dmed + funnel.notConfirmed > 0;
  const anyDay = days.some((day) => day.dms || day.taps || day.orders);
  return (
    <>
      <Section
        title="From DM to order"
        text={
          range
            ? `People messaged ${range.from === range.to ? `on ${dateText(range.from)}` : `from ${dateText(range.from)} to ${dateText(range.to)}`}, and what they did since, also after that.`
            : "Everyone messaged by this campaign, and what they did since."
        }
      >
        {anyone ? null : (
          <p className="rounded-xl bg-surface-soft p-4 text-sm">
            {range ? "Nobody was messaged in this period." : "No DMs yet. The numbers start when someone comments and gets a DM."}
          </p>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <FunnelSteps funnel={funnel} />
          <dl className="grid grid-cols-2 content-start gap-3 max-lg:*:last:col-span-2 lg:grid-cols-1">
            <Figure label="Orders" meaning={MEANING.peopleOrders}>
              <dd className={figureText}>{formatNumber(funnel.orders)}</dd>
            </Figure>
            <Figure label="Sales" meaning={MEANING.peopleSales}>
              <dd className={figureText}>{rupees(funnel.sales)}</dd>
            </Figure>
            <Figure label="Average order" meaning={MEANING.average}>
              <dd className={figureText}>
                {funnel.orders ? (
                  rupees(funnel.sales / funnel.orders)
                ) : (
                  <>
                    <span aria-hidden>-</span>
                    <span className="sr-only">No orders</span>
                  </>
                )}
              </dd>
            </Figure>
          </dl>
        </div>
        <p className="text-xs text-muted">{ESTIMATE}</p>
      </Section>
      {anyDay ? (
        <Section title="Day by day" text="What happened on each day, whenever the person was messaged. So it can add up to other numbers than above.">
          <DayChart days={days} />
        </Section>
      ) : null}
      {anyone && posts.length ? (
        <Section title="Posts" text="The same people, by post. Someone messaged for two posts is counted at both.">
          <ResultTable label="Posts" first="Post" rows={posts} rowKey={({ id }) => id} lead={(post) => <PostName post={post} />} columns={POST_COLUMNS} />
        </Section>
      ) : null}
      {anyone && products.length ? (
        <Section title="Products" text="The links sent to the same people. An order can hold other products too.">
          <ResultTable label="Products" first="Product" rows={products} rowKey={({ id }) => id ?? "deleted"} lead={productName} columns={PRODUCT_COLUMNS} />
        </Section>
      ) : null}
      <InstagramNumbers posts={posts} howToShare={howToShare === null ? null : <HowToShare canManage={howToShare} />} />
    </>
  );
}

/** What a campaign that was launched has brought. */
export function CampaignReport({ campaign, connection, canManage }: { campaign: CampaignDetail; connection: InstagramConnection; canManage: boolean }) {
  const [range, setRange] = useState<Range | null>(null);
  const started = hasStarted(campaign);
  const query = useQuery({
    ...REPORT_QUERY,
    queryKey: ["instagram", "report", campaign.id, range?.from ?? null, range?.to ?? null],
    // With its dates, so that they stay together when the figures of one period stand in for those of the next.
    queryFn: async () => ({ range, report: await api<Report>(`${CAMPAIGNS}/${campaign.id}/report?${toSearchParams({ ...range })}`) }),
    enabled: started,
    placeholderData: keepPreviousData,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
  if (!started) return null;
  const offline = query.fetchStatus === "paused";
  // Logging in again helps only for the account that is connected now.
  const askToShare = campaign.current && connection.status !== "DISCONNECTED" && !connection.insightsAllowed;
  return (
    <section aria-labelledby="campaign-results" className="space-y-6">
      <div className="space-y-3">
        <h3 id="campaign-results" className="text-base font-semibold text-ink">Results</h3>
        <Period range={range} onChange={setRange} />
      </div>
      {query.data ? (
        <Stale stale={query.isPlaceholderData && !offline}>
          {offline ? <Offline what="The results" earlier /> : query.isError ? <NotRefreshing what="This page" /> : null}
          <Results {...query.data} howToShare={askToShare ? canManage : null} />
        </Stale>
      ) : offline ? (
        <Offline what="The results" earlier={false} />
      ) : query.isError ? (
        <Card>
          <LoadError what="The results" onRetry={() => void query.refetch()} />
        </Card>
      ) : (
        <div aria-busy="true" className="space-y-6">
          <span className="sr-only" role="status">Loading the results</span>
          <Skeleton className="h-80" />
          <Skeleton className="h-64" />
        </div>
      )}
    </section>
  );
}
