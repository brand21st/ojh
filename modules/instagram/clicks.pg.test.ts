import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";
import { createCatalogDb } from "@/modules/storefront/public-catalog.testkit";

/** Real click, order, product and payment tables, and the store's real checkout. Only outgoing messages are left out. */
const holder = vi.hoisted(() => ({ admin: null as unknown }));
vi.mock("@/lib/auth/urls", async (original) => ({ ...(await original<object>()), publicAppOrigin: () => "https://www.postbus.in" }));
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => Boolean(holder.admin), createAdminClient: () => holder.admin }));
vi.mock("@/modules/storefront/order-notify", () => ({ notifyStorefrontOrderCreated: vi.fn(async () => {}) }));
vi.mock("@/modules/webhooks/publish", () => ({ publishOrderCreated: vi.fn(async () => {}) }));
vi.mock("@/modules/vachat/knowledge", () => ({ scheduleMerchantKnowledgeSync: vi.fn() }));

import { GET } from "@/app/ig/[code]/route";
import { submitPublicCustomerOrderLink } from "@/modules/customer-order-links/public";
import { submitCustomerOrderLinkSchema } from "@/modules/customer-order-links/schema";
import { createClick } from "@/modules/instagram/products";
import { attachOrder, instagramStats, openClick } from "@/modules/instagram/stats";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const HOME = "https://www.postbus.in";
const STORE = `${HOME}/store/demo`;
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IN_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 361.0.0.35.82 (iPhone15,2; iOS 18_1; en_IN; en; scale=3.00; 1179x2556; 675000000)";

let pg: PGlite;
let admin: SupabaseClient;
let chatId: string;
let counter = 0;
let logs: string[];
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;

async function product(org = ORG) {
  counter += 1;
  const [{ id }] = await rows<{ id: string }>("select public.create_inventory_product($1, $2, $3, 499, 200, true, true, 0, 5) as id", [org, `Saree ${counter}`, `SKU-${counter}`]);
  await rows("update products set public_slug = $2 where id = $1", [id, `saree-${counter}`]);
  return { id, slug: `saree-${counter}` };
}
const click = async (productId?: string, organizationId = ORG) =>
  createClick(admin, { organizationId, chatId: organizationId === ORG ? chatId : null, productId: productId ?? (await product(organizationId)).id });
const row = async (code: string) => (await rows<{ tapped_at: Date | null; order_id: string | null }>("select tapped_at, order_id from instagram_clicks where code = $1", [code]))[0];

type NewOrder = { org?: string; status?: string; paid?: string; total?: number; at?: string; preference?: string; online?: boolean; advance?: unknown };
async function order({ org = ORG, status = "IMPORTED", paid = "PENDING", total = 500, at, preference = "COD", online, advance }: NewOrder = {}) {
  const metadata = { storefront: { paymentPreference: preference, expectedAdvance: advance, ...(online ? { onlinePayment: { status: "PENDING" } } : {}) } };
  const [{ id }] = await rows<{ id: string }>(
    "insert into orders (organization_id, status, payment_status, total_amount, created_at, metadata) values ($1, $2::order_status, $3::payment_status, $4, coalesce($5::timestamptz, now()), $6) returning id",
    [org, status, paid, total, at ?? null, JSON.stringify(metadata)]
  );
  return id;
}
async function payment(orderId: string, status: string, { kind = "FULL", org = ORG } = {}) {
  counter += 1;
  const [{ id }] = await rows<{ id: string }>("select id from merchant_payment_integrations where organization_id = $1", [org]);
  await rows(
    `insert into merchant_storefront_payments (organization_id, integration_id, order_id, payment_mode, key_fingerprint, payment_kind, razorpay_order_id, amount_paise, order_total_paise, payment_status, checkout_token_hash)
     values ($1, $2, $3, 'LIVE', repeat('a', 64), $4, $5, 10000, 50000, $6, repeat('b', 64))`,
    [org, id, orderId, kind, `order_${counter}`, status]
  );
}
const pay = (orderId: string) => rows("update merchant_storefront_payments set payment_status = 'PAID' where order_id = $1", [orderId]);
/** An order as it is after a customer tapped Buy now and paid or chose COD. */
async function fromInstagram(input: NewOrder = {}) {
  const id = await order(input);
  await rows("insert into instagram_clicks (code, organization_id, order_id, tapped_at, last_opened_at) select substr(md5($1::text), 1, 16), $2, $1::uuid, t, t from (select coalesce($3::timestamptz, now()) - interval '1 hour' as t) at", [id, input.org ?? ORG, input.at ?? null]);
  return id;
}
const numbers = async (days: 7 | 30 | 90 = 30) => {
  const { orders, sales } = await instagramStats(admin, ORG, days);
  return { orders, sales };
};

const FORM = { customerName: "Rahul", phone: "9876543210", line1: "12 ABC House", city: "Kozhikode", state: "Kerala", pincode: "673001" };
/** The whole checkout request, from what the browser sent. */
const placeOrder = async (instagramClick?: unknown) => {
  const result = await submitPublicCustomerOrderLink(admin, { kind: "path", workspace: "demo" }, submitCustomerOrderLinkSchema.parse({ ...FORM, instagramClick }));
  return result as { status: string; orderId: string; orderNumber: string };
};

beforeAll(async () => {
  pg = await createCatalogDb();
  await pg.exec(`
    create type public.payment_status as enum ('PENDING', 'PAID', 'PARTIAL', 'COD', 'REFUNDED', 'FAILED');
    create type public.order_status as enum ('IMPORTED', 'READY', 'PROCESSING', 'BOOKED', 'SHIPPED', 'DELIVERED', 'FAILED', 'CANCELLED');
    alter table organizations add column name text, add column slug text, add column phone text;
    alter table orders alter column status type public.order_status using status::public.order_status, alter column created_at set default now(),
      add column payment_status public.payment_status not null default 'PENDING', add column total_amount numeric(12,2) not null default 0,
      add column subtotal numeric, add column shipping_amount numeric, add column amount_paid numeric, add column cod_amount numeric, add column extra_cod_charge numeric,
      add column source text, add column order_number text, add column customer_id uuid, add column shipping_address_id uuid, add column billing_address_id uuid,
      add column fulfillment_status text, add column metadata jsonb not null default '{}';
    alter table customers add column id uuid primary key default gen_random_uuid(), add column name text, add column phone text, add column email text;
    alter table addresses add column id uuid primary key default gen_random_uuid(), add column customer_id uuid, add column kind text, add column name text, add column phone text, add column line3 text,
      add column line1 text, add column line2 text, add column city text, add column state text, add column pincode text, add column country text;
    create table profiles (id uuid primary key);
    create table audit_logs (id bigserial primary key, organization_id uuid, actor_id uuid, action text, entity_type text, entity_id text, after jsonb);
    create table notifications (id bigserial primary key, organization_id uuid);
    create table idempotency_keys (organization_id uuid, key text, request_hash text, response jsonb, primary key (organization_id, key));
    create table customer_order_links (id uuid primary key default gen_random_uuid(), organization_id uuid, status text,
      public_workspace text, public_code text, expires_at timestamptz, created_at timestamptz default now());
    create sequence order_numbers;
    create function next_wa_pb_order_number(p_organization_id uuid) returns text language sql as $$ select 'WA-PB-' || nextval('order_numbers') $$;
  `);
  // The columns the checkout saves that this test does not look at.
  const address = (await import("@/modules/shopify/shipping-contact")).validationPatchPendingPinCheck({} as never, "manual");
  for (const column of ["address_manual_override", ...Object.keys(address)]) await pg.exec(`alter table addresses add column if not exists "${column}" text`);
  for (const column of ["product_id", "title", "sku", "weight_grams", "image_url", "length_cm", "width_cm", "height_cm"]) await pg.exec(`alter table order_line_items add column if not exists "${column}" text`);
  for (const file of [
    "20261120090000_merchant_razorpay_payments.sql",
    "20261120100000_merchant_cashfree_payments.sql",
    "20261227090000_instagram_automation.sql",
    "20261227093000_instagram_stats.sql",
    "20261227094000_instagram_sweep.sql",
    "20261227100000_instagram_campaigns.sql",
  ]) {
    await pg.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  }
  admin = createPgSupabase(pg, []) as unknown as SupabaseClient;
}, 60_000);
afterAll(() => pg.close());
beforeEach(async () => {
  await pg.exec(`
    truncate organizations, orders, customer_order_links, customers, audit_logs, idempotency_keys cascade;
    insert into organizations (id, name, slug) values ('${ORG}', 'Demo Shop', 'demo'), ('${OTHER_ORG}', 'Rival', 'rival');
    insert into customer_order_links (organization_id, status, public_workspace) values ('${ORG}', 'ACTIVE', 'demo'), ('${OTHER_ORG}', 'ACTIVE', 'rival');
    insert into storefront_settings (organization_id, store_name, published) values ('${ORG}', 'Demo', true);
  `);
  for (const org of [ORG, OTHER_ORG]) {
    await rows("insert into merchant_payment_integrations (organization_id, webhook_token) values ($1::uuid, md5($1::text) || substr(md5($1::text), 1, 16))", [org]);
  }
  chatId = (await rows<{ id: string }>(`
    with c as (insert into instagram_connections (organization_id, ig_user_id) values ('${ORG}', '1784') returning id)
    insert into instagram_chats (organization_id, connection_id, customer_igsid) select '${ORG}', id, '125' from c returning id`))[0].id;
  holder.admin = admin;
  logs = [];
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((line) => void logs.push(String(line)));
  vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "false");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("opening a Buy now link", () => {
  it("redirects to the product with ?ig= and records one tap", async () => {
    const { id, slug } = await product();
    const code = await click(id);
    expect(await openClick(admin, code, IN_APP)).toBe(`${STORE}/products/${slug}?ig=${code}`);
    const { tapped_at: first } = await row(code);
    expect(first).toBeInstanceOf(Date);
    expect(await openClick(admin, code, SAFARI)).toBe(`${STORE}/products/${slug}?ig=${code}`);
    expect((await row(code)).tapped_at).toEqual(first);
    expect((await instagramStats(admin, ORG, 7)).taps).toBe(1);
  });

  it("uses the store's own subdomain when those are on", async () => {
    vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", HOME);
    const { id, slug } = await product();
    const url = new URL(await openClick(admin, await click(id), SAFARI));
    expect([url.hostname.split(".")[0], url.pathname]).toEqual(["demo", `/products/${slug}`]);
  });

  it("opens the store home when the product was hidden or deleted", async () => {
    const hidden = await product();
    const deleted = await product();
    const codes = [await click(hidden.id), await click(deleted.id)];
    await rows("update products set store_visible = false where id = $1", [hidden.id]);
    await rows("delete from products where id = $1", [deleted.id]);
    for (const code of codes) {
      expect(await openClick(admin, code, SAFARI)).toBe(`${STORE}?ig=${code}`);
      expect((await row(code)).tapped_at).not.toBeNull();
    }
  });

  it("opens the store home, not a missing page, when the store is unpublished", async () => {
    const code = await click();
    await rows("update storefront_settings set published = false");
    expect(await openClick(admin, code, SAFARI)).toBe(`${STORE}?ig=${code}`);
  });

  it("never opens another workspace's product or store", async () => {
    const theirs = await product(OTHER_ORG);
    const code = await click(theirs.id, ORG);
    expect(await openClick(admin, code, SAFARI)).toBe(`${STORE}?ig=${code}`);
    // Without a live address of its own, the shop's name must not lead to the store that has that address.
    await rows("update customer_order_links set status = 'DISABLED' where organization_id = $1", [ORG]);
    await rows("update organizations set name = 'Rival' where id = $1", [ORG]);
    expect(await openClick(admin, code, SAFARI)).toBe(HOME);
  });

  it("opens postbus.in for an unknown code", async () => {
    for (const code of ["AAAAAAAAAAAAAAAA", "", "short", "https://evil.example", "//evil.example/aa", "AAAAAAAAAAAAAAA\n", "a".repeat(5000)]) {
      expect(await openClick(admin, code, SAFARI)).toBe(HOME);
    }
  });

  it("does not count link-preview bots", async () => {
    const { id, slug } = await product();
    const code = await click(id);
    for (const agent of [
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",
      "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
      "meta-externalfetcher/1.1",
      "Instagram 361.0.0.35.82 Android (34/14; 420dpi; 1080x2340; samsung; SM-S911B)",
      "WhatsApp/2.24.20.89 A",
      "WhatsApp/2.2447.4 W",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0 Safari/537.36",
      "curl/8.5.0",
      "",
      null,
    ]) {
      expect(await openClick(admin, code, agent as string)).toBe(`${STORE}/products/${slug}?ig=${code}`);
    }
    expect((await row(code)).tapped_at).toBeNull();
    // A phone brand, not a bot.
    await openClick(admin, code, "Mozilla/5.0 (Linux; Android 13; CUBOT X70) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36");
    expect((await row(code)).tapped_at).not.toBeNull();
  });

  it("still opens the product when the tap cannot be saved, and postbus.in when nothing can be read", async () => {
    const { id, slug } = await product();
    const code = await click(id);
    const readOnly = { from: (table: string) => Object.assign(admin.from(table), { update: () => { throw new Error("read only"); } }) } as unknown as SupabaseClient;
    expect(await openClick(readOnly, code, SAFARI)).toBe(`${STORE}/products/${slug}?ig=${code}`);
    const down = { from: () => { throw new Error("down"); } } as unknown as SupabaseClient;
    expect(await openClick(down, code, SAFARI)).toBe(HOME);
    expect(logs).toHaveLength(2);
    expect(logs.join()).not.toContain(code);
  });
});

describe("a tap that is slow to save", () => {
  it("does not hold up the customer", async () => {
    const { id, slug } = await product();
    const code = await click(id);
    const never = { eq: () => never, is: () => new Promise(() => {}) };
    const slow = { from: (table: string) => Object.assign(admin.from(table), { update: () => never }) } as unknown as SupabaseClient;
    const started = Date.now();
    expect(await openClick(slow, code, SAFARI)).toBe(`${STORE}/products/${slug}?ig=${code}`);
    expect(Date.now() - started).toBeLessThan(2500);
    expect(logs).toHaveLength(1);
  });
});

describe("/ig/{code}", () => {
  const open = (code: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
    GET(new NextRequest(`https://www.postbus.in/ig/${code}?next=https://evil.example`, { method: init.method, headers: { "user-agent": IN_APP, ...init.headers } }), { params: Promise.resolve({ code }) });

  it("answers 302 without caching, also when Instagram is switched off", async () => {
    vi.stubEnv("INSTAGRAM_ENABLED", "false");
    const { id, slug } = await product();
    const code = await click(id);
    const response = await open(code);
    expect([response.status, response.headers.get("location"), response.headers.get("cache-control")]).toEqual([302, `${STORE}/products/${slug}?ig=${code}`, "no-store"]);
    expect((await row(code)).tapped_at).not.toBeNull();
  });

  it("does not count HEAD requests or prefetches", async () => {
    const code = await click();
    for (const init of [
      { method: "HEAD" },
      { headers: { purpose: "prefetch" } },
      { headers: { "sec-purpose": "prefetch;prerender" } },
      { headers: { "x-moz": "prefetch" } },
      { headers: { "x-purpose": "preview" } },
    ]) {
      expect((await open(code, init)).status).toBe(302);
    }
    expect((await row(code)).tapped_at).toBeNull();
  });

  it("opens postbus.in when the server has no database", async () => {
    holder.admin = null;
    expect((await open("AAAAAAAAAAAAAAAA")).headers.get("location")).toMatch(/^https:\/\/www\.postbus\.in\/?$/);
  });
});

describe("placing an order", () => {
  const tapped = async (ago = "1 hour", org = ORG) => {
    const code = await click(undefined, org);
    await rows(`update instagram_clicks set tapped_at = now() - interval '${ago}', last_opened_at = now() - interval '${ago}' where code = $1`, [code]);
    return code;
  };

  it("attaches the order to the tapped click", async () => {
    const code = await tapped();
    const { orderId } = await placeOrder(code);
    expect((await row(code)).order_id).toBe(orderId);
    expect(logs).toEqual([]);
  });

  it("places the order when the code is bad, old or from another store", async () => {
    const theirs = await tapped("1 hour", OTHER_ORG);
    const old = await tapped("8 days");
    const untapped = await click();
    const codes = [undefined, null, 42, {}, "bad", "x' or 1=1 --aaaaa", "AAAAAAAAAAAAAAAA", old, theirs, untapped];
    for (const code of codes) expect(await placeOrder(code)).toMatchObject({ status: "SUBMITTED", orderNumber: expect.any(String) });
    expect((await rows("select id from orders")).length).toBe(codes.length);
    expect(await rows("select code from instagram_clicks where order_id is not null")).toEqual([]);
  });

  it("ignores a code last opened more than 7 days ago", async () => {
    const old = await tapped("7 days 1 minute");
    const recent = await tapped("6 days 23 hours");
    await placeOrder(old);
    const { orderId } = await placeOrder(recent);
    expect([(await row(old)).order_id, (await row(recent)).order_id]).toEqual([null, orderId]);
  });

  it("counts an order after an old link was opened again, still as one tap at its first time", async () => {
    const code = await tapped("60 days");
    const { tapped_at: first } = await row(code);
    await openClick(admin, code, "WhatsApp/2.24.20.89 A");
    await placeOrder(code);
    expect((await row(code)).order_id).toBeNull();
    await openClick(admin, code, SAFARI);
    const { orderId } = await placeOrder(code);
    expect(await row(code)).toEqual({ tapped_at: first, order_id: orderId });
    await rows("update orders set payment_status = 'COD' where id = $1", [orderId]);
    expect(await instagramStats(admin, ORG, 30)).toMatchObject({ taps: 0, orders: 1 });
    expect(await instagramStats(admin, ORG, 90)).toMatchObject({ taps: 1, orders: 1 });
  });

  it("keeps the first order when the customer orders again with the same click", async () => {
    const code = await tapped();
    const { orderId } = await placeOrder(code);
    // This form has no cart, so the seller sets the payment. A cart order chooses COD at checkout.
    await rows("update orders set payment_status = 'COD' where id = $1", [orderId]);
    expect((await placeOrder(code)).status).toBe("SUBMITTED");
    expect((await row(code)).order_id).toBe(orderId);
    expect(logs).toEqual([]);
  });

  it("never attaches one order twice, or another workspace's order", async () => {
    const [first, second] = [await tapped(), await tapped()];
    const mine = await order();
    await attachOrder(admin, { organizationId: ORG, code: first, orderId: await order({ org: OTHER_ORG }) });
    expect((await row(first)).order_id).toBeNull();
    for (const code of [first, second]) await attachOrder(admin, { organizationId: ORG, code, orderId: mine });
    expect([(await row(first)).order_id, (await row(second)).order_id]).toEqual([mine, null]);
  });

  const attach = (code: string, orderId: string) => attachOrder(admin, { organizationId: ORG, code, orderId });

  it("counts the COD order once when an online payment was abandoned before it", async () => {
    const code = await tapped();
    const abandoned = await order({ preference: "PREPAID", online: true });
    await payment(abandoned, "CREATED");
    await attach(code, abandoned);
    expect((await row(code)).order_id).toBe(abandoned);
    const cod = await order({ total: 300 });
    await attach(code, cod);
    expect((await row(code)).order_id).toBe(cod);
    expect(await numbers()).toEqual({ orders: 1, sales: 300 });
  });

  it("gives the tap to a new order after the first was cancelled, inside the 7 days only", async () => {
    const [code, old] = [await tapped(), await tapped()];
    const cancelled = [await order({ status: "CANCELLED" }), await order({ status: "CANCELLED" })];
    await attach(code, cancelled[0]);
    await attach(old, cancelled[1]);
    await rows("update instagram_clicks set tapped_at = now() - interval '8 days', last_opened_at = now() - interval '8 days' where code = $1", [old]);
    const next = await order();
    await attach(old, next);
    expect((await row(old)).order_id).toBe(cancelled[1]);
    await attach(code, next);
    expect((await row(code)).order_id).toBe(next);
  });

  it("leaves exactly one order when two arrive together", async () => {
    const code = await tapped();
    const both = [await order(), await order()];
    await Promise.all(both.map((id) => attach(code, id)));
    expect(both).toContain((await row(code)).order_id);
    expect(await numbers()).toEqual({ orders: 1, sales: 500 });
    expect(logs).toEqual([]);
  });

  it("places the order when counting fails or hangs", async () => {
    const code = await tapped();
    const withRpc = (attach: () => unknown) => {
      const own = { from: admin.from.bind(admin), rpc: (name: string, args: Record<string, unknown>) => (name === "instagram_attach_order" ? attach() : admin.rpc(name, args)) };
      return submitPublicCustomerOrderLink(own as never, { kind: "path", workspace: "demo" }, submitCustomerOrderLinkSchema.parse({ ...FORM, instagramClick: code }));
    };
    await expect(withRpc(() => { throw new Error("boom"); })).resolves.toMatchObject({ status: "SUBMITTED" });
    await expect(withRpc(() => Promise.reject(new Error("boom")))).resolves.toMatchObject({ status: "SUBMITTED" });
    await expect(withRpc(() => ({ data: null, error: { code: "PGRST202", message: "missing" } }))).resolves.toMatchObject({ status: "SUBMITTED" });
    const started = Date.now();
    await expect(withRpc(() => new Promise(() => {}))).resolves.toMatchObject({ status: "SUBMITTED" });
    expect(Date.now() - started).toBeLessThan(2500);
    expect(logs).toHaveLength(4);
  });
});

describe("instagramStats", () => {
  it("counts COD at once and online only when paid", async () => {
    await fromInstagram({ total: 500 });
    await fromInstagram({ total: 300, paid: "COD", status: "READY" });
    const online = await fromInstagram({ total: 700, preference: "PREPAID", online: true });
    await payment(online, "CREATED");
    const manual = await fromInstagram({ total: 40, preference: "PREPAID" });
    expect(await numbers()).toEqual({ orders: 2, sales: 800 });
    for (const status of ["FAILED", "AUTHORIZED", "PROCESSING", "REFUNDED"]) {
      await rows("update merchant_storefront_payments set payment_status = $1", [status]);
      expect(await numbers()).toEqual({ orders: 2, sales: 800 });
    }
    await pay(online);
    expect(await numbers()).toEqual({ orders: 3, sales: 1500 });
    // Paid to the seller directly and confirmed by hand.
    await rows("update orders set payment_status = 'PAID' where id = $1", [manual]);
    expect(await numbers()).toEqual({ orders: 4, sales: 1540 });
  });

  it("drops cancelled orders from orders and sales", async () => {
    await fromInstagram({ total: 500 });
    const cancelled = await fromInstagram({ total: 300 });
    const paid = await fromInstagram({ total: 200, preference: "PREPAID", paid: "PAID" });
    expect(await numbers()).toEqual({ orders: 3, sales: 1000 });
    await rows("update orders set status = 'CANCELLED' where id = any($1::uuid[])", [[cancelled, paid]]);
    expect(await numbers()).toEqual({ orders: 1, sales: 500 });
  });

  it("does not count a COD advance until it is paid", async () => {
    const started = await fromInstagram({ online: true, advance: 100 });
    await payment(started, "CREATED", { kind: "COD_ADVANCE" });
    // The gateway could not be reached when the order was placed, so there is no payment row yet.
    const notStarted = await fromInstagram({ online: true, advance: 100 });
    expect(await numbers()).toEqual({ orders: 0, sales: 0 });
    await payment(notStarted, "CREATED", { kind: "COD_ADVANCE" });
    await pay(started);
    await pay(notStarted);
    expect(await numbers()).toEqual({ orders: 2, sales: 1000 });
  });

  it("does not count a COD advance paid straight to the seller until the seller confirms it", async () => {
    const direct = await fromInstagram({ advance: 100 });
    const paidInFull = await fromInstagram({ advance: "100.50" });
    await fromInstagram({ total: 300, advance: 0 });
    await fromInstagram({ total: 20, advance: "0.00" });
    await fromInstagram({ total: 1, advance: null });
    expect(await numbers()).toEqual({ orders: 3, sales: 321 });
    await rows("update orders set payment_status = 'PARTIAL', status = 'READY' where id = $1", [direct]);
    expect(await numbers()).toEqual({ orders: 4, sales: 821 });
    await rows("update orders set payment_status = 'PAID', status = 'READY' where id = $1", [paidInFull]);
    expect(await numbers()).toEqual({ orders: 5, sales: 1321 });
  });

  it("survives a malformed advance, and waits for the seller as the order page does", async () => {
    for (const advance of ["abc", "1e", {}, [], true, "-", "1e999999"]) await fromInstagram({ advance });
    await fromInstagram({ total: 300 });
    expect(await numbers()).toEqual({ orders: 1, sales: 300 });
    await rows("update orders set payment_status = 'PARTIAL'");
    expect((await numbers()).orders).toBe(8);
  });

  it("does not count a COD order without an advance that was refunded or failed", async () => {
    const counted = await fromInstagram({ total: 500 });
    await fromInstagram({ total: 300, advance: 0 });
    for (const status of ["REFUNDED", "FAILED"]) {
      await rows("update orders set payment_status = $2::payment_status where id = $1", [counted, status]);
      expect(await numbers()).toEqual({ orders: 1, sales: 300 });
    }
  });

  it("says no for another workspace's order", async () => {
    const id = await order();
    const counts = async (org: string) => (await rows<{ yes: boolean }>("select instagram_order_counts($1, $2) as yes", [org, id]))[0].yes;
    expect([await counts(ORG), await counts(OTHER_ORG)]).toEqual([true, false]);
  });

  it("counts days in India time", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T20:00:00Z") }); // 26 December, 1:30 at night in India
    await fromInstagram({ total: 1, at: "2026-12-19T18:29:59Z" }); // 19 December, 23:59:59
    await fromInstagram({ total: 10, at: "2026-12-19T18:30:00Z" }); // 20 December, 00:00
    expect(await numbers(7)).toEqual({ orders: 1, sales: 10 });
    expect(await numbers(30)).toEqual({ orders: 2, sales: 11 });
    const code = await click();
    await rows("update instagram_clicks set tapped_at = '2026-12-19T18:29:59Z' where code = $1", [code]);
    const before = (await instagramStats(admin, ORG, 7)).taps;
    await rows("update instagram_clicks set tapped_at = '2026-12-19T18:30:00Z' where code = $1", [code]);
    expect((await instagramStats(admin, ORG, 7)).taps).toBe(before + 1);
  });

  it("counts chats with a customer message in the period, not chats only the shop wrote in", async () => {
    const save = (sender: string, daysAgo: number, chat = chatId) =>
      rows("select instagram_save_message($1, $2, $3, 'sent', now() - make_interval(days => $4), 'hi')", [ORG, chat, sender, daysAgo]);
    await save("ai", 0);
    await save("customer", 40);
    expect([(await instagramStats(admin, ORG, 30)).chats, (await instagramStats(admin, ORG, 90)).chats]).toEqual([0, 1]);
    await save("customer", 1);
    await save("customer", 0);
    expect((await instagramStats(admin, ORG, 30)).chats).toBe(1);
  });

  it("counts only this workspace", async () => {
    await fromInstagram({ org: OTHER_ORG });
    const theirs = await click(undefined, OTHER_ORG);
    await openClick(admin, theirs, SAFARI);
    // A click of ours that points at their order, and a payment row of theirs on our order.
    await rows("insert into instagram_clicks (code, organization_id, tapped_at, last_opened_at, order_id) values ('BBBBBBBBBBBBBBBB', $1, now(), now(), $2)", [ORG, await order({ org: OTHER_ORG })]);
    expect(await instagramStats(admin, ORG, 90)).toEqual({ chats: 0, taps: 1, orders: 0, sales: 0 });
    expect(await instagramStats(admin, OTHER_ORG, 90)).toMatchObject({ taps: 2, orders: 1, sales: 500 });
  });

  it("keeps counting an order after its chat was deleted, and stops when the order is", async () => {
    const id = await fromInstagram();
    await rows("update instagram_clicks set chat_id = $1", [chatId]);
    await rows("delete from instagram_chats");
    expect(await numbers()).toEqual({ orders: 1, sales: 500 });
    await rows("delete from orders where id = $1", [id]);
    expect(await numbers()).toEqual({ orders: 0, sales: 0 });
  });

  it("is open to the server only", async () => {
    const access = await rows<{ name: string; anon: boolean; member: boolean; server: boolean; path: string[] }>(`
      select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as member,
        has_function_privilege('service_role', p.oid, 'execute') as server, p.proconfig as path
      from pg_proc p where p.proname in ('instagram_stats', 'instagram_order_counts', 'instagram_attach_order') order by 1`);
    expect(access).toHaveLength(3);
    for (const entry of access) expect(entry).toMatchObject({ anon: false, member: false, server: true, path: ["search_path=public"] });
    await fromInstagram();
    await pg.exec("set role service_role");
    try {
      expect(await numbers()).toEqual({ orders: 1, sales: 500 });
    } finally {
      await pg.exec("reset role");
    }
  });
});
