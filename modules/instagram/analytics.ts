import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { UTF8_BOM, toCsv } from "@/lib/csv";
import { campaignStatus, type Campaign, type CampaignStatus } from "@/modules/instagram/campaigns";
import type { Post, PostNumbers } from "@/modules/instagram/client";
import { unwrap } from "@/modules/instagram/db";

/**
 * What Instagram brought. There are two ways of counting. Never put them in one table without saying which is which:
 * - People (`Funnel`): the people sent a DM in the period, and what they did because of it, whenever they did it.
 * - By date (`Totals`, `ByDate`, `CampaignDay`): what happened in the period, whenever the DM went out.
 * All days are India days. An order counts as everywhere else: COD when placed, online when paid, cancelled left out.
 * `sales` is in rupees, with paise.
 */

/** People steps. Each step is part of the one before, except that a person can tap without answering. */
export type Funnel = {
  /** People sent a campaign DM. Someone with DMs for two posts counts once in the campaign and once in each post. */
  dmed: number;
  /** People whose DM Instagram never confirmed, and who did not react to it either. Not part of `dmed`. */
  notConfirmed: number;
  /**
   * Of `dmed`: wrote back within 7 days. A message answers only the newest DM before it. So someone who writes after two DMs
   * counts as not answered on the first one's post, and in a period that ends before the second.
   */
  answered: number;
  /** Of `dmed`: opened a Buy now link of this campaign. */
  tapped: number;
  /** Of `tapped`: placed at least one order that counts. */
  ordered: number;
  /** Orders of the people in `ordered`, so at least as many. */
  orders: number;
  /** The full amount of these orders. */
  sales: number;
};

/** By date. */
export type Totals = {
  /** Chats in which the customer wrote. A campaign's: they wrote within 7 days of its DM. */
  chats: number;
  /** Buy now links opened for the first time. Links, not people: `Funnel.tapped` counts people. */
  taps: number;
  /** Orders placed on these days, also when the link was opened before. */
  orders: number;
  sales: number;
};
/** By date. `dms` are messages, not people. */
export type ByDate = Totals & { dms: number };
/** By date, `day` as 2026-12-25. Messages, links and orders, not people. */
export type CampaignDay = { day: string; dms: number; taps: number; orders: number };

export type CampaignSummary = Pick<
  Campaign,
  "id" | "connectionId" | "name" | "posts" | "launchedAt" | "startsAt" | "endsAt" | "pausedAt" | "archivedAt" | "createdAt"
> & {
  status: CampaignStatus;
  /** Comments of the last 7 days that got no DM because no product was left, and the time of the newest. For "No product available". */
  noProducts: { count: number; lastAt: string | null };
  /** The same for DMs that surely did not go out: Instagram refused them, they waited too long, or they failed again and again. */
  failed: { count: number; lastAt: string | null };
};

/**
 * The numbers are Instagram's own totals since the post was published, whatever the period: of each the newest that is
 * known, up to 48 hours late. Never subtract two of them.
 */
export type PostResult = Post &
  PostNumbers & {
    /** Set when the post was deleted from Instagram. It keeps its last numbers. */
    missingAt: string | null;
    /** What to say for each number that is null. `not_shared`: the seller did not allow Instagram's numbers. */
    whyMissing: "not_shared" | "not_available_yet";
  };

/** By the product whose link was opened: the order can hold other products too. */
export type ProductResult = {
  /** Null, with the name, for all products that were deleted since. */
  id: string | null;
  name: string | null;
  /** Links opened for the first time, not people. */
  taps: number;
  orders: number;
  sales: number;
};

export type CampaignReport = {
  funnel: Funnel;
  /** By date, every day of the period up to today. The only part that is not about the people in `funnel`. */
  days: CampaignDay[];
  /** People steps for each post, the best first: the chosen posts, and others that had a DM in the period. */
  posts: Array<PostResult & Funnel>;
  /** The links sent to the people in `funnel`, whenever they opened them. Orders and sales add up to those of `funnel`. */
  products: ProductResult[];
};

/** Everything here is by date. The lists are complete, the best first, and leave out what had nothing in the period. */
export type AccountReport = {
  /** The last days, today included. The same as instagramStats. */
  now: Totals;
  /** The same stretch moved back by the number of days, up to the same time of day, because today is not over. So part of a day lies between the two. */
  before: Totals;
  /** Adds up to `now`. */
  bySource: { campaigns: Totals; chats: Totals };
  /** Adds up to `bySource.campaigns`. Archived campaigns too. */
  campaigns: Array<CampaignSummary & ByDate>;
  /** Posts of campaigns. Adds up to `bySource.campaigns` too. */
  posts: Array<PostResult & ByDate>;
  /** From campaigns and chats. Taps, orders and sales add up to `now`. */
  products: ProductResult[];
  ai: {
    /** Answers that the AI wrote and Instagram took. One with cards is one. */
    replies: number;
    /** Chats that the AI handed to the seller, also when they were dealt with since. */
    handedOver: number;
  };
};

const MAX_DAYS = 366;
const DAY_MS = 24 * 60 * 60_000;
const isId = (id: string) => z.guid().safeParse(id).success;

type Dates = Omit<CampaignSummary, "status">;
const withStatus = <T extends Dates>(row: T, now: Date) => ({ ...row, status: campaignStatus(row, now) });

/**
 * Every campaign that is not archived, or with `archived` only those that are. The newest first, also drafts and those of an
 * earlier account. People steps of its whole life.
 */
export async function campaignList(
  admin: SupabaseClient,
  organizationId: string,
  { archived = false }: { archived?: boolean } = {}
): Promise<Array<CampaignSummary & Funnel>> {
  const now = new Date();
  const rows = unwrap<Array<Dates & Funnel>>(
    "read the campaign results",
    await admin.rpc("instagram_campaign_list", { p_org: organizationId, p_archived: archived, p_now: now.toISOString() })
  );
  return rows.map((row) => withStatus(row, now));
}

function checkRange({ from, to }: { from: string; to: string }) {
  const invalid = (message: string) => new AppError(ERROR_CODES.VALIDATION_ERROR, message);
  if (![from, to].every((day) => z.iso.date().safeParse(day).success)) throw invalid("Choose the dates again.");
  if (from > to) throw invalid("The first day must not be after the last day.");
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS >= MAX_DAYS) throw invalid(`Choose at most ${MAX_DAYS} days.`);
}

/** `from` and `to` are India dates such as 2026-12-25, both included. Null is the whole campaign. Null when the campaign is not this workspace's. */
export async function campaignReport(
  admin: SupabaseClient,
  organizationId: string,
  campaignId: string,
  range: { from: string; to: string } | null
): Promise<CampaignReport | null> {
  if (range) checkRange(range);
  if (!isId(campaignId)) return null;
  return unwrap(
    "read a campaign's results",
    await admin.rpc("instagram_campaign_report", {
      p_org: organizationId,
      p_campaign: campaignId,
      p_from: range?.from ?? null,
      p_to: range?.to ?? null,
      p_now: new Date().toISOString(),
    })
  );
}

/** The last `days` days in India, today included. */
export async function accountReport(admin: SupabaseClient, organizationId: string, days: 7 | 30 | 90): Promise<AccountReport> {
  const now = new Date();
  const report = unwrap<Omit<AccountReport, "campaigns"> & { campaigns: Array<Dates & ByDate> }>(
    "read the account's results",
    await admin.rpc("instagram_account_report", { p_org: organizationId, p_days: days, p_now: now.toISOString() })
  );
  return { ...report, campaigns: report.campaigns.map((row) => withStatus(row, now)) };
}

// ---------------------------------------------------------------- CSV

const INDIA_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
const day = (time: string | null) => (time ? INDIA_DAY.format(new Date(time)) : null);
const STATUS: Record<CampaignStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  active: "Active",
  paused: "Paused",
  ended: "Ended",
  archived: "Archived",
};
const MISSING = { not_shared: "Not shared", not_available_yet: "Not available yet" };
/** toCsv makes text safe that starts with = + - @ or a tab, but not with this. */
const safe = (cell: unknown) => (typeof cell === "string" && cell.startsWith("\n") ? `'${cell}` : cell);

/** The campaigns, an empty line, and the posts, for Excel. By date, as in the report. */
export function reportCsv(report: Pick<AccountReport, "campaigns" | "posts">): string {
  const byDate = ({ dms, chats, taps, orders, sales }: ByDate) => [dms, chats, taps, orders, sales];
  const counted = ["DMs", "Chats", "Taps", "Orders", "Sales (Rs)"];
  const campaigns = [
    ["Campaign", "Status", "Started", "Ends", ...counted],
    ...report.campaigns.map((row) => [
      row.name,
      STATUS[row.status],
      day(row.startsAt && row.launchedAt && Date.parse(row.startsAt) > Date.parse(row.launchedAt) ? row.startsAt : row.launchedAt) ?? "Not launched",
      day(row.endsAt) ?? "No end date",
      ...byDate(row),
    ]),
  ];
  const posts = [
    ["Post", "Type", "Published", "On Instagram", "Caption", ...["Views", "Reach", "Likes", "Comments", "Saves", "Shares"].map((name) => `${name} (since published)`), ...counted],
    ...report.posts.map((row) => [
      // A bare id is a long number, which Excel would round.
      row.permalink ?? `Post ${row.id}`,
      row.isReel ? "Reel" : "Post",
      day(row.postedAt) ?? MISSING.not_available_yet,
      row.missingAt ? `Deleted, seen on ${day(row.missingAt)}` : "Yes",
      row.caption ?? "Not given by Instagram",
      ...[row.views, row.reach, row.likes, row.comments, row.saves, row.shares].map((number) => number ?? MISSING[row.whyMissing]),
      ...byDate(row),
    ]),
  ];
  return UTF8_BOM + toCsv([...campaigns, [], ...posts].map((row) => row.map(safe)));
}
