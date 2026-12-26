import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { ok } from "@/lib/api/response";
import { istCalendarDate } from "@/lib/dashboard/billing-announcement";
import { createAdminClient } from "@/lib/supabase/admin";
import { accountReport, campaignReport, reportCsv, type AccountReport } from "@/modules/instagram/analytics";
import { campaignDetail, campaignListView, mediaPage } from "@/modules/instagram/campaign-dashboard";
import { LIMITS } from "@/modules/instagram/campaign-rules";
import {
  archiveCampaign,
  campaignSchema,
  deleteDraft,
  endCampaign,
  launchCampaign,
  pauseCampaign,
  resumeCampaign,
  saveCampaign,
} from "@/modules/instagram/campaigns";
import {
  INSTAGRAM_STATE_COOKIE,
  disconnect,
  loadConnection,
  startConnect,
  stateCookieOptions,
  type Connection,
} from "@/modules/instagram/connection";
import { CHAT_FILTERS, changeAiState, currentPause, listChats, readThread, sendSellerReply, tryReply } from "@/modules/instagram/dashboard";
import { isInstagramOpenForOrg } from "@/modules/instagram/flags";
import { chosenProducts, storeReady } from "@/modules/instagram/products";
import { INACTIVE_COUPON, linkStory, saveMention, storiesView } from "@/modules/instagram/story-dashboard";
import { storyLinkSchema, storyMentionSchema } from "@/modules/instagram/rules";
import { instagramStats } from "@/modules/instagram/stats";
import { freeRepliesLeft, replyBilling } from "@/modules/instagram/usage";
import { couponWindowState, type CouponStatus } from "@/modules/storefront/coupons/engine";

const settingsSchema = z.strictObject({
  aiOn: z.boolean().optional(),
  commentsOn: z.boolean().optional(),
  storiesOn: z.boolean().optional(),
  tone: z.enum(["friendly", "professional", "short"]).optional(),
  shopFacts: z.string().trim().max(2000).optional(),
  couponIds: z.array(z.uuid()).max(5).optional(),
});

const statsSchema = z.enum(["7", "30", "90"]).default("30").transform((value) => Number(value) as 7 | 30 | 90);
/** Both days or neither. Whether they are a good range is checked where the report is made. */
const rangeSchema = z.union([
  z.object({ from: z.string(), to: z.string() }),
  z.object({ from: z.null(), to: z.null() }).transform(() => null),
]);
const filterSchema = z.enum(CHAT_FILTERS).default("all");
const messageSchema = z.strictObject({ text: z.string().trim().min(1).max(4000), requestId: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) });
const chatSchema = z.strictObject({ aiState: z.enum(["on", "paused"]) });
const trySchema = z.strictObject({ question: z.string().trim().min(1).max(1000) });
/** The version that was edited. */
const seenSchema = z.looseObject({ updatedAt: z.string().min(1).max(40) });
/** The editor makes the id of a new campaign, so that a lost answer does not end in two drafts. */
const newIdSchema = z.looseObject({ id: z.uuid().optional() });
const productIdsSchema = z.array(z.uuid()).max(LIMITS.products);
const archivedSchema = z.enum(["0", "1"]).default("0");
const afterSchema = z.string().max(1000).optional();

const CAMPAIGN_ACTIONS = { pause: pauseCampaign, resume: resumeCampaign, end: endCampaign, archive: archiveCampaign };

const STORE_PROBLEM = {
  unpublished: "Publish your Mini Store first. The AI sends customers there to buy.",
  no_products: "Add at least one visible product to your Mini Store first.",
};

const LIVE: Array<Connection["status"]> = ["CONNECTED", "RECONNECT_NEEDED"];

export type InstagramView = {
  connection: Pick<
    Connection,
    "status" | "username" | "aiOn" | "commentsOn" | "storiesOn" | "tone" | "shopFacts" | "couponIds" | "pauseReason" | "insightsAllowed"
  > | null;
  /** Null while no account is connected. */
  freeReplies: { left: number; total: number } | null;
  /** Why customers cannot buy from the Mini Store, which AI replies need. */
  storeProblem: keyof typeof STORE_PROBLEM | null;
  /** What pays for AI replies in this workspace. Null when that could not be read, or no account is connected. */
  billing: "wallet" | "credits" | null;
  /** What the wallet pays for one reply, in micros. Null when that could not be read, or credits pay. */
  replyPrice: string | null;
};

/** What the dashboard may see. Fields are named one by one, so a new column never leaks by itself. */
async function publicView(db: SupabaseClient, organizationId: string): Promise<InstagramView> {
  const connection = await loadConnection(db, organizationId);
  if (!connection) return { connection: null, freeReplies: null, storeProblem: null, billing: null, replyPrice: null };
  const { status, username, aiOn, commentsOn, storiesOn, tone, shopFacts, couponIds, insightsAllowed } = connection;
  const live = LIVE.includes(status);
  const [pauseReason, freeReplies, store, paid] = await Promise.all([
    live ? currentPause(db, connection) : null,
    live ? freeRepliesLeft(db, organizationId) : null,
    live ? storeReady(db, organizationId) : null,
    live ? replyBilling(organizationId) : null,
  ]);
  return {
    connection: { status, username, aiOn, commentsOn, storiesOn, tone, shopFacts, couponIds, pauseReason, insightsAllowed },
    freeReplies,
    storeProblem: store && !store.ok ? store.reason : null,
    billing: paid?.billing ?? null,
    replyPrice: paid?.replyPrice ?? null,
  };
}

async function assertStoreReady(db: SupabaseClient, organizationId: string) {
  const store = await storeReady(db, organizationId);
  if (!store.ok) throw new AppError(ERROR_CODES.VALIDATION_ERROR, STORE_PROBLEM[store.reason], { reason: store.reason });
}

async function assertActiveCoupons(db: SupabaseClient, organizationId: string, ids: string[]) {
  if (!ids.length) return;
  const { data, error } = await db
    .from("storefront_coupons")
    .select("id, status, starts_at, ends_at")
    .eq("organization_id", organizationId)
    .in("id", ids);
  if (error) throw new Error(`Coupons could not be read: ${error.message}`);
  const active = (data ?? []).filter(
    (row) => couponWindowState({ status: row.status as CouponStatus, startsAt: row.starts_at, endsAt: row.ends_at }) === "ACTIVE"
  );
  if (active.length !== ids.length) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, INACTIVE_COUPON);
  }
}

async function saveSettings(db: SupabaseClient, organizationId: string, body: unknown) {
  const input = settingsSchema.parse(body);
  const couponIds = input.couponIds && [...new Set(input.couponIds)];
  if (couponIds) await assertActiveCoupons(db, organizationId, couponIds);
  if (input.aiOn) await assertStoreReady(db, organizationId);
  const changes = {
    ai_on: input.aiOn,
    comments_on: input.commentsOn,
    stories_on: input.storiesOn,
    tone: input.tone,
    shop_facts: input.shopFacts,
    coupon_ids: couponIds,
  };
  const { data, error } = await db
    .from("instagram_connections")
    .update({
      ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)),
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", organizationId)
    .in("status", LIVE)
    // A deletion that is still running has switched everything off, and nothing may switch it on again.
    .is("deletion_code", null)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(`Instagram settings could not be saved: ${error.message}`);
  if (data) return;
  const connection = await loadConnection(db, organizationId);
  if (!connection || !LIVE.includes(connection.status)) throw notConnected();
  throw new AppError(
    ERROR_CODES.CONFLICT,
    "This Instagram account's data is being deleted, so nothing can be changed here. You can connect it again when that is finished."
  );
}

const notConnected = () => new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Connect an Instagram account first.");
const readBody = (request: NextRequest) => request.json().catch(() => null);

async function handleCampaigns(request: NextRequest, db: SupabaseClient, { organizationId, userId }: TenantContext, [id, action, ...rest]: string[]) {
  const { method } = request;
  if (!id) {
    if (method === "GET") {
      const archived = archivedSchema.parse(request.nextUrl.searchParams.get("archived") ?? undefined) === "1";
      return campaignListView(db, organizationId, archived);
    }
    if (method === "POST") {
      const { id: newId, ...fields } = newIdSchema.parse(await readBody(request));
      return campaignDetail(db, organizationId, await saveCampaign(db, organizationId, userId, campaignSchema.parse(fields), undefined, undefined, newId));
    }
    return null;
  }
  if (!action) {
    if (method === "GET") return campaignDetail(db, organizationId, id);
    if (method === "PATCH") {
      const { updatedAt, ...fields } = seenSchema.parse(await readBody(request));
      const input = campaignSchema.parse(fields);
      return campaignDetail(db, organizationId, await saveCampaign(db, organizationId, userId, input, id, updatedAt));
    }
    if (method === "DELETE") {
      await deleteDraft(db, organizationId, id);
      return { deleted: true };
    }
    return null;
  }
  if (rest.length) return null;
  if (method === "GET" && action === "report") {
    const params = request.nextUrl.searchParams;
    const range = rangeSchema.safeParse({ from: params.get("from"), to: params.get("to") });
    if (!range.success) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose the first and the last day.");
    const report = await campaignReport(db, organizationId, id, range.data);
    if (!report) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "This campaign was not found.");
    return report;
  }
  if (method !== "POST") return null;
  if (action === "launch") {
    const { updatedAt } = seenSchema.parse(await readBody(request));
    return campaignDetail(db, organizationId, await launchCampaign(db, organizationId, id, updatedAt));
  }
  // Without a version: stopping DMs must always work.
  if (!Object.hasOwn(CAMPAIGN_ACTIONS, action)) return null;
  return campaignDetail(db, organizationId, await CAMPAIGN_ACTIONS[action as keyof typeof CAMPAIGN_ACTIONS](db, organizationId, id));
}

export type AnalyticsView = AccountReport & { days: 7 | 30 | 90 };

/** The campaigns and posts of the period, as a file for Excel. */
async function exportReport(db: SupabaseClient, organizationId: string, days: 7 | 30 | 90) {
  const now = Date.now();
  const report = await accountReport(db, organizationId, days);
  const [from, to] = [days - 1, 0].map((ago) => istCalendarDate(new Date(now - ago * 24 * 60 * 60_000)));
  return new Response(reportCsv(report), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="instagram-results-${from}-to-${to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

/** The tables are closed to signed-in users, so this uses the service role and every query names the workspace. */
export async function handleInstagramRoutes(request: NextRequest, ctx: TenantContext, key: string, slugs: string[]) {
  if (slugs[0] !== "instagram") return null;
  if (!isInstagramOpenForOrg(ctx.organizationId)) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
  const db = createAdminClient();

  if (key === "GET instagram") return publicView(db, ctx.organizationId);

  if (key === "POST instagram/connect") {
    const { url, state } = startConnect(ctx);
    const response = ok({ url });
    response.cookies.set(INSTAGRAM_STATE_COOKIE, state, stateCookieOptions());
    return response;
  }

  if (key === "POST instagram/disconnect") {
    await disconnect(db, ctx.organizationId);
    return publicView(db, ctx.organizationId);
  }

  if (key === "PATCH instagram/settings") {
    await saveSettings(db, ctx.organizationId, await readBody(request));
    return publicView(db, ctx.organizationId);
  }

  if (key === "POST instagram/try") {
    const { question } = trySchema.parse(await readBody(request));
    const connection = await loadConnection(db, ctx.organizationId);
    if (!connection || !LIVE.includes(connection.status)) throw notConnected();
    await assertStoreReady(db, ctx.organizationId);
    return tryReply(db, connection, question);
  }

  const params = request.nextUrl.searchParams;
  if (key === "GET instagram/stats") {
    const days = statsSchema.parse(params.get("days") ?? undefined);
    return { days, ...(await instagramStats(db, ctx.organizationId, days)) };
  }

  if (key === "GET instagram/analytics") {
    const days = statsSchema.parse(params.get("days") ?? undefined);
    return { days, ...(await accountReport(db, ctx.organizationId, days)) } satisfies AnalyticsView;
  }
  if (key === "GET instagram/analytics/export") {
    return exportReport(db, ctx.organizationId, statsSchema.parse(params.get("days") ?? undefined));
  }

  if (key === "GET instagram/chats") {
    return listChats(db, ctx.organizationId, { filter: filterSchema.parse(params.get("filter") ?? undefined), before: params.get("before") });
  }

  if (key === "GET instagram/stories") return storiesView(db, ctx.organizationId);
  if (key === "PUT instagram/stories/link") return linkStory(db, ctx.organizationId, storyLinkSchema.parse(await readBody(request)));
  if (key === "PUT instagram/stories/mention") return saveMention(db, ctx.organizationId, storyMentionSchema.parse(await readBody(request)));

  if (slugs[1] === "campaigns") return handleCampaigns(request, db, ctx, slugs.slice(2));
  if (key === "GET instagram/media") return mediaPage(db, ctx.organizationId, afterSchema.parse(params.get("after") || undefined));
  if (key === "GET instagram/products") {
    return chosenProducts(db, ctx.organizationId, productIdsSchema.parse((params.get("ids") ?? "").split(",").filter(Boolean)));
  }

  if (slugs[1] === "chats" && slugs[2]) {
    const chatId = slugs[2];
    if (slugs.length === 3 && request.method === "GET") return readThread(db, ctx.organizationId, chatId);
    if (slugs.length === 3 && request.method === "PATCH") {
      return changeAiState(db, ctx.organizationId, chatId, chatSchema.parse(await readBody(request)).aiState);
    }
    if (slugs.length === 4 && slugs[3] === "messages" && request.method === "POST") {
      const { text, requestId } = messageSchema.parse(await readBody(request));
      return sendSellerReply(db, { organizationId: ctx.organizationId, userId: ctx.userId, chatId, text, requestId });
    }
  }

  return null;
}
