import type { SupabaseClient } from "@supabase/supabase-js";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError } from "@/lib/logger";
import { unwrap } from "@/modules/instagram/db";
import { storePublicUrl } from "@/modules/storefront/host";

const CLICK_CODE = /^[A-Za-z0-9_-]{16}$/;
const message = (error: unknown) => (error instanceof Error ? error.message : "unknown");

const COUNTING_LIMIT_MS = 1000;

/** Counting must not hold up a customer: rejects after a second. An answer that comes later is ignored, also a failed one. */
async function inTime<T>(work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), COUNTING_LIMIT_MS);
  });
  try {
    return await Promise.race([work, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- opening a Buy now link

/** "CUBOT" is a phone brand. */
const BOT = /compatible;|externalhit|meta-external|facebookcatalog|(?<!cu)bot\b|crawler|spider|preview|headless/i;

/**
 * Browsers, and the ones inside Instagram and WhatsApp, all start with "Mozilla/".
 * The apps' own link-preview fetchers ("WhatsApp/2...", "Instagram 361...", "facebookexternalhit/1.1") do not.
 */
function isPerson(userAgent: string | null) {
  return Boolean(userAgent?.startsWith("Mozilla/")) && !BOT.test(userAgent ?? "");
}

/** The numbers count the first tap. The 7 days for an order count from the last one, as they do in the customer's browser. */
async function saveTap(admin: SupabaseClient, organizationId: string, code: string, first: boolean) {
  const now = new Date().toISOString();
  const save = (values: { tapped_at?: string; last_opened_at: string }) =>
    admin.from("instagram_clicks").update(values).eq("organization_id", organizationId).eq("code", code);
  try {
    unwrap("save the tap", await inTime(first ? save({ tapped_at: now, last_opened_at: now }).is("tapped_at", null) : save({ last_opened_at: now })));
  } catch (error) {
    // The customer can still buy. Only the counting is lost.
    logError("instagram.tap_not_saved", { organizationId, message: message(error) });
  }
}

/** The product's page, or the store's home when the product cannot be bought. Null when the store has no address. */
async function shopAddress(admin: SupabaseClient, organizationId: string, productId: string | null, code: string) {
  const [link, settings, product] = await Promise.all([
    // Not storefrontPublicPath: without a live address it makes one from the shop's name, which can be another shop's.
    admin.from("customer_order_links").select("public_workspace").eq("organization_id", organizationId).eq("status", "ACTIVE")
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("storefront_settings").select("published").eq("organization_id", organizationId).maybeSingle(),
    productId
      ? admin.from("products").select("public_slug").eq("organization_id", organizationId).eq("id", productId).eq("active", true).eq("store_visible", true).maybeSingle()
      : null,
  ]);
  const workspace = unwrap<{ public_workspace: string | null } | null>("read the store address", link)?.public_workspace;
  if (!workspace) return null;
  // The home page says when a store is closed. A product page would only say "not found".
  const slug = settings.data?.published === false ? null : product?.data?.public_slug;
  return storePublicUrl(workspace, `${slug ? `/products/${encodeURIComponent(slug)}` : ""}?ig=${code}`, publicAppOrigin());
}

/**
 * Where `/ig/{code}` leads. Counts the first tap by a person; a null userAgent is never counted.
 * Always gives an address: postbus.in when the code is unknown or nothing can be read.
 */
export async function openClick(admin: SupabaseClient, code: string, userAgent: string | null): Promise<string> {
  if (!CLICK_CODE.test(code)) return publicAppOrigin();
  try {
    const click = unwrap<{ organization_id: string; product_id: string | null; tapped_at: string | null } | null>(
      "read the click",
      await admin.from("instagram_clicks").select("organization_id, product_id, tapped_at").eq("code", code).maybeSingle()
    );
    if (!click) return publicAppOrigin();
    const [address] = await Promise.all([
      shopAddress(admin, click.organization_id, click.product_id, code),
      isPerson(userAgent) ? saveTap(admin, click.organization_id, code, !click.tapped_at) : null,
    ]);
    return address ?? publicAppOrigin();
  } catch (error) {
    logError("instagram.link_not_opened", { message: message(error) });
    return publicAppOrigin();
  }
}

// ---------------------------------------------------------------- orders

/** Marks an order as coming from Instagram. Never throws, and gives up after a second: the order matters, the count does not. */
export async function attachOrder(admin: SupabaseClient, input: { organizationId: string; code: string; orderId: string }): Promise<void> {
  const { organizationId, code, orderId } = input;
  if (!CLICK_CODE.test(code)) return;
  try {
    unwrap("attach the order", await inTime(admin.rpc("instagram_attach_order", { p_org: organizationId, p_code: code, p_order: orderId })));
  } catch (error) {
    logError("instagram.order_not_attached", { organizationId, orderId, message: message(error) });
  }
}

// ---------------------------------------------------------------- numbers

export type InstagramStats = { chats: number; taps: number; orders: number; sales: number };

/** The last `days` days in India, today included. */
export async function instagramStats(admin: SupabaseClient, organizationId: string, days: 7 | 30 | 90): Promise<InstagramStats> {
  const row = unwrap<InstagramStats>(
    "read the numbers",
    await admin.rpc("instagram_stats", { p_org: organizationId, p_days: days, p_now: new Date().toISOString() })
  );
  return { chats: Number(row.chats), taps: Number(row.taps), orders: Number(row.orders), sales: Number(row.sales) };
}
