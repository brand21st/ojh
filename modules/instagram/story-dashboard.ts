import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { connectedAccount, readAccount, type PostView } from "@/modules/instagram/campaign-dashboard";
import { checkOwnProducts } from "@/modules/instagram/campaigns";
import { listStories } from "@/modules/instagram/client";
import type { Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { chosenProducts, type ChosenProduct } from "@/modules/instagram/products";
import { LINK_HOURS, MAX_DM_BYTES, mentionText, storyMentionRuleSchema, storyReplyRuleSchema } from "@/modules/instagram/rules";
import { loadOffers } from "@/modules/instagram/tools";

/** What the Stories tab reads and saves. Every query names the workspace. */

export const INACTIVE_COUPON = "Choose only coupons that are active now.";

export type StoryView = Pick<PostView, "id" | "permalink" | "thumbnailUrl" | "postedAt"> & { products: ChosenProduct[] };
export type MentionView = { on: boolean; message: string; couponId: string | null };
export type StoriesView = {
  /** Newest first. Null when Instagram could not be read. */
  stories: StoryView[] | null;
  storiesError: { message: string; reconnect: boolean } | null;
  /** Null until it is saved for the first time. */
  mention: MentionView | null;
  /** Those that work now, each with the line a customer gets. */
  coupons: Array<{ id: string; code: string; text: string }>;
  /** Set while Instagram's limit holds back every DM. */
  repliesWaitUntil: string | null;
};

const liveStories = (admin: SupabaseClient, conn: Connection) => readAccount(admin, conn, "stories", (token) => listStories(token, conn.igUserId));

async function readStories(admin: SupabaseClient, conn: Connection): Promise<Pick<StoriesView, "stories" | "storiesError">> {
  const { organizationId } = conn;
  let live: Awaited<ReturnType<typeof liveStories>>;
  try {
    live = await liveStories(admin, conn);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { stories: null, storiesError: { message: error.message, reconnect: error.code === ERROR_CODES.INTEGRATION_NOT_CONNECTED } };
  }
  const rows = unwrap<Array<{ config: unknown }>>(
    "read the story links",
    await admin
      .from("instagram_rules")
      .select("config")
      .eq("organization_id", organizationId)
      .eq("kind", "story_reply")
      .eq("enabled", true)
      .gte("created_at", new Date(Date.now() - LINK_HOURS * 60 * 60_000).toISOString())
  );
  const ids = new Set(live.map(({ id }) => id));
  const links = rows.flatMap(({ config }) => storyReplyRuleSchema.safeParse(config).data ?? []).filter(({ storyId }) => ids.has(storyId));
  const products = new Map((await chosenProducts(admin, organizationId, links.flatMap(({ productIds }) => productIds))).map((product) => [product.id, product]));
  const linked = new Map(links.map(({ storyId, productIds }) => [storyId, productIds.flatMap((id) => products.get(id) ?? [])]));
  return {
    stories: live
      .map(({ id, permalink, thumbnailUrl, postedAt }) => ({ id, permalink, thumbnailUrl, postedAt, products: linked.get(id) ?? [] }))
      .sort((a, b) => Date.parse(b.postedAt ?? "") - Date.parse(a.postedAt ?? "") || 0),
    storiesError: null,
  };
}

async function readMention(admin: SupabaseClient, organizationId: string): Promise<MentionView | null> {
  const row = unwrap<{ enabled: boolean; config: unknown } | null>(
    "read the mention message",
    await admin.from("instagram_rules").select("enabled, config").eq("organization_id", organizationId).eq("kind", "story_mention").maybeSingle()
  );
  const rule = storyMentionRuleSchema.safeParse(row?.config);
  return row && rule.success ? { on: row.enabled, ...rule.data } : null;
}

/** The ids of the coupons go in the address of a request, which has a limit. */
const COUPONS_AT_ONCE = 100;

async function readCoupons(admin: SupabaseClient, organizationId: string): Promise<StoriesView["coupons"]> {
  const now = new Date().toISOString();
  const coupons: StoriesView["coupons"] = [];
  for (let after = ""; ; ) {
    const rows = unwrap<Array<{ id: string; code: string }>>(
      "list the coupons",
      await admin
        .from("storefront_coupons")
        .select("id, code")
        .eq("organization_id", organizationId)
        .eq("status", "ACTIVE")
        .or(`ends_at.is.null,ends_at.gt.${now}`)
        .gt("code", after)
        .order("code", { ascending: true })
        .limit(COUPONS_AT_ONCE)
    );
    // A code is used once in a workspace.
    const ids = new Map(rows.map(({ id, code }) => [code, id]));
    const offers = await loadOffers(admin, organizationId, rows.map(({ id }) => id));
    coupons.push(...offers.map(({ code, text }) => ({ id: ids.get(code)!, code, text })));
    if (rows.length < COUPONS_AT_ONCE) break;
    after = rows[rows.length - 1].code;
  }
  return coupons.sort((a, b) => a.code.localeCompare(b.code));
}

export async function storiesView(admin: SupabaseClient, organizationId: string): Promise<StoriesView> {
  const conn = await connectedAccount(admin, organizationId);
  const [stories, mention, coupons] = await Promise.all([readStories(admin, conn), readMention(admin, organizationId), readCoupons(admin, organizationId)]);
  const waits = conn.sendAfter && Date.parse(conn.sendAfter) > Date.now();
  return { ...stories, mention, coupons, repliesWaitUntil: waits ? conn.sendAfter : null };
}

async function saveRule(admin: SupabaseClient, conn: Connection, kind: "story_reply" | "story_mention", config: Record<string, unknown>, enabled: boolean) {
  const saved = unwrap<boolean>(
    "save a story rule",
    await admin.rpc("instagram_save_story_rule", { p_org: conn.organizationId, p_connection: conn.id, p_kind: kind, p_config: config, p_enabled: enabled })
  );
  if (!saved) throw new AppError(ERROR_CODES.CONFLICT, "This Instagram account was disconnected, or its data is being deleted, so nothing was saved. Load the page again.");
}

/** Only for a story that is live now. Taking the link away always works. */
export async function linkStory(admin: SupabaseClient, organizationId: string, input: { storyId: string; productIds: string[] }): Promise<{ products: ChosenProduct[] }> {
  const { storyId, productIds } = input;
  const conn = await connectedAccount(admin, organizationId);
  if (productIds.length) {
    if (!(await liveStories(admin, conn)).some(({ id }) => id === storyId)) {
      throw new AppError(ERROR_CODES.CONFLICT, "This story is not live any more. Load your stories again.", { reason: "not_live" });
    }
    await checkOwnProducts(admin, organizationId, { mode: "pick", ids: productIds });
  }
  await saveRule(admin, conn, "story_reply", { storyId, productIds }, true);
  return { products: await chosenProducts(admin, organizationId, productIds) };
}

export async function saveMention(admin: SupabaseClient, organizationId: string, { on, message, couponId }: MentionView): Promise<MentionView> {
  const conn = await connectedAccount(admin, organizationId);
  const [offer] = couponId ? await loadOffers(admin, organizationId, [couponId]) : [];
  if (couponId && !offer) throw new AppError(ERROR_CODES.VALIDATION_ERROR, INACTIVE_COUPON, { field: "couponId" });
  if (Buffer.byteLength(mentionText(message, offer?.text ?? null)) > MAX_DM_BYTES) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `This message is too long for one Instagram DM${offer ? " together with the coupon" : ""}. Make it shorter.`,
      { field: "message" }
    );
  }
  await saveRule(admin, conn, "story_mention", { message, couponId }, on);
  return { on, message, couponId };
}
