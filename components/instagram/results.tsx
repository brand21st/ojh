"use client";

import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ImageOff } from "lucide-react";
import { Defined } from "@/components/instagram/defined";
import { dateOf, kindOf } from "@/components/instagram/post-picker";
import { ConnectButton } from "@/components/instagram/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCurrency, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ByDate, PostResult, ProductResult, Totals } from "@/modules/instagram/analytics";

/** What the overview, the analytics and a campaign's results share. `ByDate` and people steps are never put in one table. */

/** A minute, so that a report is not asked for more often. It stops while its tab is not shown. */
export const REPORT_QUERY = { staleTime: 60_000, refetchInterval: 60_000 };

export const rupees = (value: number | undefined) => formatCurrency(value === undefined ? undefined : Math.round(value)).replace(/\.00$/, "");

/** As instagram_order_counts does it. */
export const COUNTED =
  "COD orders count when placed, or if an advance is due, once it is confirmed. Other orders count when paid. Cancelled and refunded orders are left out.";

/** From the table in the design. One wording for each number, wherever it stands. */
export const MEANING = {
  dmed: "People who were sent a DM by this campaign. Someone with more than one DM counts once.",
  dmedPost: "People who were sent a DM for a comment on this post.",
  answered: "Of the people DMed, those who wrote back within 7 days. A reply counts for the newest DM before it.",
  tapped: "Of the people DMed, those who opened a Buy now link from this campaign.",
  ordered: `Of the people who tapped, those whose tap led to an order. ${COUNTED}`,
  peopleOrders: `Orders of the people who ordered. One person can order more than once. ${COUNTED}`,
  average: "Sales divided by the number of orders.",
  chats: "Chats in which the customer wrote to you in this period.",
  campaignChats: "Chats in which the customer wrote in this period. A chat belongs to a campaign when they wrote within 7 days of its DM.",
  taps: "Buy now links that were opened for the first time. This counts links, not people.",
  orders: `Orders placed after a tap on a Buy now link. ${COUNTED}`,
  sales: `The full amount of orders placed after a tap on a Buy now link. ${COUNTED}`,
  peopleSales: `The full amount of the orders of the people who ordered. ${COUNTED}`,
  dms: "DMs that campaigns sent in this period. This counts messages, not people.",
  aiReplies: "Answers that the AI wrote and sent.",
  handedOver: "Chats that the AI passed to you because a person had to answer, also those you have dealt with since.",
};

export const ESTIMATE = "Orders and sales are an estimate: orders placed in the same browser within 7 days of a Buy now tap.";

// ---------------------------------------------------------------- a part of the page

/** `text` says which people or which days its numbers are about. */
export function Section({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardHeader className="p-4 sm:p-6">
        <CardTitle as="h3">{title}</CardTitle>
        <CardDescription>{text}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">{children}</CardContent>
    </Card>
  );
}

/** A request without internet waits, and that is no error. `earlier`: there are numbers from before to look at. */
export function Offline({ what, earlier }: { what: string; earlier: boolean }) {
  return (
    <p role="status" className="rounded-xl border border-border bg-surface-soft p-4 text-sm text-foreground">
      You are offline. {earlier ? "These are still the earlier numbers. The new ones load" : `${what} load`} when you are connected again.
    </p>
  );
}

/** Keeps the numbers of the period before in sight, but pale, while the new ones load. */
export function Stale({ stale, children }: { stale: boolean; children: ReactNode }) {
  return (
    <div aria-busy={stale} className={cn("space-y-6 transition-opacity", stale && "opacity-50")}>
      {children}
    </div>
  );
}

export function Pressed({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "min-h-11 rounded-lg border border-border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:min-h-9",
        pressed ? "border-transparent bg-ink text-background" : "text-muted hover:bg-surface-soft hover:text-foreground"
      )}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- single figures

export function Figure({ label, meaning, children }: { label: string; meaning: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-border p-4">
      <dt className="text-xs text-muted">
        <Defined label={label} meaning={meaning} />
      </dt>
      {children}
    </div>
  );
}

export const figureText = "mt-1 text-lg font-semibold text-ink [overflow-wrap:anywhere] sm:text-2xl";

/** Null when there was nothing to compare with. */
function changeOf(now: number, before: number): { up: boolean | null; text: string } | null {
  if (!before) return null;
  const percent = Math.round((Math.abs(now - before) / before) * 100);
  if (now === before) return { up: null, text: "Same as before" };
  if (!percent) return { up: null, text: "About the same as before" };
  return { up: now > before, text: `${now > before ? "Up" : "Down"} ${formatNumber(percent)}% from ` };
}

function Change({ now, before, show }: { now: number; before: number; show: (value: number) => string }) {
  const change = changeOf(now, before);
  if (!change) return null;
  const Arrow = change.up ? ArrowUp : ArrowDown;
  return (
    <dd className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">
      {change.up === null ? null : <Arrow aria-hidden className="mr-0.5 inline size-3 align-[-1px]" />}
      {change.text}
      {change.up === null ? null : show(before)}
    </dd>
  );
}

const TOTALS: Array<{ key: keyof Totals; label: string; meaning: string; show: (value: number) => string }> = [
  { key: "chats", label: "Chats", meaning: MEANING.chats, show: formatNumber },
  { key: "taps", label: "Buy now taps", meaning: MEANING.taps, show: formatNumber },
  { key: "orders", label: "Orders", meaning: MEANING.orders, show: formatNumber },
  { key: "sales", label: "Sales", meaning: MEANING.sales, show: rupees },
];

/** The four figures by date, on the overview and in the analytics. Without `now` they are still loading. */
export function Figures({ now, before }: { now?: Totals; before?: Totals }) {
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {TOTALS.map(({ key, label, meaning, show }) => (
        <Figure key={key} label={label} meaning={meaning}>
          <dd className={figureText}>{now ? show(now[key]) : <Skeleton className="h-8 w-16" />}</dd>
          {now && before ? <Change now={now[key]} before={before[key]} show={show} /> : null}
        </Figure>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- lists

export type Column<T> = { label: string; meaning?: string; value: (row: T) => ReactNode };

const FIRST = 10;

/** A table. On a phone each row is a block with its own names. The best first, 10 until the seller asks for all. */
export function ResultTable<T>({
  label,
  first,
  rows,
  rowKey,
  lead,
  columns,
  instead,
}: {
  label: string;
  /** The name of the first column. */
  first: string;
  rows: T[];
  rowKey: (row: T) => string;
  lead: (row: T) => ReactNode;
  columns: Column<T>[];
  /** One text in place of all numbers of a row. */
  instead?: (row: T) => string | null;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <div className="space-y-3">
      <table aria-label={label} className="w-full text-sm max-lg:block">
        <thead className="border-b border-border text-xs text-muted max-lg:hidden">
          <tr>
            <th scope="col" className="py-2 pr-3 text-left font-medium">{first}</th>
            {columns.map((column) => (
              <th key={column.label} scope="col" className="whitespace-nowrap py-2 pl-3 text-right font-medium">
                {column.meaning ? <Defined label={column.label} meaning={column.meaning} /> : column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border max-lg:block">
          {shown.map((row) => {
            const text = instead?.(row) ?? null;
            return (
              <tr key={rowKey(row)} className={cn("max-lg:grid max-lg:gap-3 max-lg:py-4 max-lg:first:pt-0", columns.length === 4 ? "max-lg:grid-cols-2" : "max-lg:grid-cols-3")}>
                <td className="align-middle max-lg:col-span-full lg:w-2/5 lg:py-3 lg:pr-3">{lead(row)}</td>
                {text !== null ? (
                  <td data-value colSpan={columns.length} className="text-xs text-muted max-lg:col-span-full lg:pl-3 lg:text-right">{text}</td>
                ) : (
                  columns.map((column) => (
                    <td key={column.label} className="min-w-0 align-middle font-medium tabular-nums text-ink [overflow-wrap:anywhere] lg:py-3 lg:pl-3 lg:text-right">
                      <span className="block text-xs font-normal text-muted lg:hidden">
                        {column.meaning ? <Defined label={column.label} meaning={column.meaning} /> : column.label}
                      </span>
                      <span data-value>{column.value(row)}</span>
                    </td>
                  ))
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > FIRST ? (
        <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `Show the first ${FIRST}` : `Show all ${formatNumber(rows.length)}`}
        </Button>
      ) : null}
    </div>
  );
}

/** All of these are by date. */
export const EARNED_COLUMNS: Column<Pick<Totals, "taps" | "orders" | "sales">>[] = [
  { label: "Taps", meaning: MEANING.taps, value: ({ taps }) => formatNumber(taps) },
  { label: "Orders", meaning: MEANING.orders, value: ({ orders }) => formatNumber(orders) },
  { label: "Sales", meaning: MEANING.sales, value: ({ sales }) => rupees(sales) },
];
export const TOTAL_COLUMNS: Column<Totals>[] = [
  { label: "Chats", meaning: MEANING.campaignChats, value: ({ chats }) => formatNumber(chats) },
  ...EARNED_COLUMNS,
];
export const DATE_COLUMNS: Column<ByDate>[] = [{ label: "DMs", meaning: MEANING.dms, value: ({ dms }) => formatNumber(dms) }, ...TOTAL_COLUMNS];

export function PostName({ post }: { post: PostResult }) {
  const [broken, setBroken] = useState(false);
  const caption = post.caption?.replace(/\s+/g, " ").trim();
  const title = caption || `${kindOf(post)} without a caption`;
  return (
    <div className="flex min-w-0 items-center gap-3">
      {post.thumbnailUrl && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element -- Instagram's addresses change and expire
        <img src={post.thumbnailUrl} alt="" loading="lazy" onError={() => setBroken(true)} className="size-11 shrink-0 rounded-lg bg-surface-soft object-cover" />
      ) : (
        <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-surface-soft text-muted">
          <ImageOff className="size-4" />
        </span>
      )}
      <div className="min-w-0">
        {post.permalink && !post.missingAt ? (
          <a
            href={post.permalink}
            target="_blank"
            rel="noreferrer"
            dir="auto"
            className="line-clamp-2 font-medium text-ink underline-offset-2 [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {title}
            <span className="sr-only"> (opens Instagram)</span>
          </a>
        ) : (
          <span dir="auto" className="line-clamp-2 font-medium text-ink [overflow-wrap:anywhere]">{title}</span>
        )}
        <span className="block text-xs text-muted">
          {kindOf(post)}, {dateOf(post)}
          {post.missingAt ? <span className="block text-foreground">Deleted on Instagram</span> : null}
        </span>
      </div>
    </div>
  );
}

export const productName = ({ id, name }: ProductResult) => (
  <span dir="auto" className="font-medium text-ink [overflow-wrap:anywhere]">{id ? (name ?? "Product without a name") : "Products you deleted"}</span>
);

// ---------------------------------------------------------------- Instagram's own numbers

const NUMBERS = [
  ["views", "Views", "How often the post was viewed."],
  ["reach", "Reach", "How many accounts saw the post."],
  ["likes", "Likes", "Likes on the post."],
  ["comments", "Comments", "Comments on the post."],
  ["saves", "Saves", "How often the post was saved."],
  ["shares", "Shares", "How often the post was shared."],
] as const;
const MISSING = { not_shared: "Not shared", not_available_yet: "Not available yet" };
const hasNone = (post: PostResult) => NUMBERS.every(([key]) => post[key] === null);
/** Some or all of its numbers are missing because the seller does not share them. */
export const isNotShared = (post: PostResult) => post.whyMissing === "not_shared" && NUMBERS.some(([key]) => post[key] === null);

const NUMBER_COLUMNS: Column<PostResult>[] = NUMBERS.map(([key, label, meaning]) => ({
  label,
  meaning: `${meaning} Instagram's own number since the post was published.`,
  value: (post) => (post[key] === null ? <span className="text-xs font-normal text-muted">{MISSING[post.whyMissing]}</span> : formatNumber(post[key])),
}));

/** Only for the account that is connected now. */
export function HowToShare({ canManage }: { canManage: boolean }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface-soft p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <p>
        You do not share Instagram&apos;s numbers with PostBus.{" "}
        {canManage ? "To see them here, press Reconnect and leave every permission on." : "Ask an owner or admin to reconnect Instagram and leave every permission on."}
      </p>
      {canManage ? (
        <div className="shrink-0">
          <ConnectButton label="Reconnect" />
        </div>
      ) : null}
    </div>
  );
}

/** `howToShare` is shown once, when a number is missing because it is not shared. */
export function InstagramNumbers({ posts, onlyActive = false, howToShare }: { posts: PostResult[]; /** The list leaves out posts without campaign activity. */ onlyActive?: boolean; howToShare: ReactNode }) {
  if (!posts.length) return null;
  return (
    <Section
      title="Your posts on Instagram"
      text={`${onlyActive ? "Only posts with campaign activity in this period. " : ""}Instagram's own totals since each post was published, whatever period you choose here. Views from ads are left out.`}
    >
      {posts.some(isNotShared) ? howToShare : null}
      {posts.every((post) => hasNone(post) && isNotShared(post)) ? (
        <p className="text-sm">Views, reach, likes, comments, saves and shares: Not shared.</p>
      ) : (
        <>
          <ResultTable
            label="Your posts on Instagram"
            first="Post"
            rows={posts}
            rowKey={(post) => post.id}
            lead={(post) => <PostName post={post} />}
            columns={NUMBER_COLUMNS}
            instead={(post) => (hasNone(post) ? MISSING[post.whyMissing] : null)}
          />
          <p className="text-xs text-muted">Instagram&apos;s own numbers can be up to 48 hours late.</p>
        </>
      )}
    </Section>
  );
}
