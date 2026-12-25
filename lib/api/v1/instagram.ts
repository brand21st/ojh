import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { ok } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { INSTAGRAM_STATE_COOKIE, disconnect, loadConnection, startConnect, stateCookieOptions } from "@/modules/instagram/connection";
import { isInstagramOpenForOrg } from "@/modules/instagram/flags";
import { storeReady } from "@/modules/instagram/products";
import { couponWindowState, type CouponStatus } from "@/modules/storefront/coupons/engine";

const settingsSchema = z.strictObject({
  aiOn: z.boolean().optional(),
  commentsOn: z.boolean().optional(),
  storiesOn: z.boolean().optional(),
  tone: z.enum(["friendly", "professional", "short"]).optional(),
  shopFacts: z.string().trim().max(2000).optional(),
  couponIds: z.array(z.uuid()).max(5).optional(),
});

const STORE_PROBLEM = {
  unpublished: "Publish your Mini Store before you turn on AI replies.",
  no_products: "Add at least one visible product to your Mini Store before you turn on AI replies.",
};

/** What the dashboard may see. Fields are named one by one, so a new column never leaks by itself. */
async function publicView(db: SupabaseClient, organizationId: string) {
  const connection = await loadConnection(db, organizationId);
  if (!connection) return { connection: null };
  const { status, username, aiOn, commentsOn, storiesOn, tone, shopFacts, couponIds, pauseReason } = connection;
  return { connection: { status, username, aiOn, commentsOn, storiesOn, tone, shopFacts, couponIds, pauseReason } };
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
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose only coupons that are active now.");
  }
}

async function saveSettings(db: SupabaseClient, organizationId: string, body: unknown) {
  const input = settingsSchema.parse(body);
  const couponIds = input.couponIds && [...new Set(input.couponIds)];
  if (couponIds) await assertActiveCoupons(db, organizationId, couponIds);
  if (input.aiOn) {
    const store = await storeReady(db, organizationId);
    if (!store.ok) throw new AppError(ERROR_CODES.VALIDATION_ERROR, STORE_PROBLEM[store.reason], { reason: store.reason });
  }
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
    .in("status", ["CONNECTED", "RECONNECT_NEEDED"])
    .select("id")
    .maybeSingle();
  if (error) throw new Error(`Instagram settings could not be saved: ${error.message}`);
  if (!data) throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Connect an Instagram account first.");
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
    await saveSettings(db, ctx.organizationId, await request.json().catch(() => null));
    return publicView(db, ctx.organizationId);
  }

  return null;
}
