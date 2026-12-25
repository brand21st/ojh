/** Test-only: a shop with products, coupons, policies, plan and chats on the real migrations, a scripted AI and a pretend Meta. */
import { readFileSync, readdirSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { encryptSecret } from "@/lib/security/crypto";
import type { ChatFetch, ToolCall } from "@/modules/agent-core/loop";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";
import { catalogClient, createCatalogDb } from "@/modules/storefront/public-catalog.testkit";

export const ORG = "40000000-0000-4000-8000-00000000000a";
export const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";

const migration = (file: string) => readFileSync(`supabase/migrations/${file}`, "utf8");
const CATALOG = new Set(["products", "product_groups", "product_categories", "product_category_members"]);

export async function createShopDb() {
  const pg = await createCatalogDb();
  await pg.exec(`
    alter table organizations add column name text, add column slug text, add column updated_at timestamptz default now();
    create function public.is_platform_admin() returns boolean language sql as $$ select false $$;
    create table profiles(id uuid primary key);
    create table platform_admins(user_id uuid, email text);
    create table platform_settings(id integer primary key default 1, updated_at timestamptz default now());
    insert into platform_settings(id) values (1);
    create table payments(id uuid primary key default gen_random_uuid(), organization_id uuid, subscription_id uuid, amount_paise bigint, currency text,
      status text, razorpay_payment_id text, razorpay_order_id text, billing_cycle text, method text, failure_reason text, paid_at timestamptz,
      refunded_at timestamptz, created_at timestamptz default now(), payment_purpose text not null default 'subscription');
    create table subscriptions(id uuid primary key default gen_random_uuid(), organization_id uuid not null, status text not null, current_period_end timestamptz,
      expires_at timestamptz, trial_end timestamptz, trial_cohort text, cancel_at_period_end boolean not null default false,
      razorpay_subscription_id text, shopify_subscription_id text, created_at timestamptz not null default now());
    create table notifications(id uuid primary key default gen_random_uuid(), organization_id uuid not null, type text not null, title text not null,
      body text, entity_type text, entity_id uuid, created_at timestamptz not null default clock_timestamp());
    create table customer_order_links(id uuid primary key default gen_random_uuid(), organization_id uuid, status text, public_workspace text,
      public_code text, expires_at timestamptz, created_at timestamptz default now());
    create table tracking_pages(organization_id uuid primary key, subdomain text, status text);
    create table organization_policies(organization_id uuid primary key, shipping_policy_body text default '', contact_body text default '',
      returns_body text default '', terms_body text default '', privacy_policy_body text default '', returns_enabled boolean default true);
  `);
  for (const file of ["20261119130000_storefront_coupons.sql", "20261224100000_store_delivery_charges.sql", "20261008120000_ai_credits.sql", "20261008180000_ai_credit_wallet.sql"]) {
    await pg.exec(migration(file));
  }
  // The rest of this file is about images and needs many more tables.
  const studio = migration("20261011140000_ai_image_studio.sql");
  await pg.exec(`
    alter table ai_credit_ledger drop constraint ai_credit_ledger_status_chk;
    alter table ai_credit_ledger add constraint ai_credit_ledger_status_chk check (status in ('POSTED','REVERSED','RESERVED','RELEASED'));
  `);
  await pg.exec(studio.slice(studio.indexOf("create or replace function public.reserve_ai_credits(")));
  for (const file of readdirSync("supabase/migrations").filter((name) => /^20261227.*instagram/.test(name)).sort()) await pg.exec(migration(file));

  const catalog = await catalogClient(pg, { reads: [], failing: null });
  const other = createPgSupabase(pg, []);
  const admin = {
    from(table: string) {
      if (CATALOG.has(table)) return catalog.from(table);
      const query = other.from(table);
      if (table === "subscriptions") {
        // The test client does not know joins. The plan's own row does not matter here.
        const select = query.select.bind(query);
        query.select = () => select("*");
      }
      return query;
    },
    rpc: other.rpc,
  } as unknown as SupabaseClient;
  return { pg, admin };
}

/** Two shops with a store, a plan and a connected account. */
export async function resetShops(pg: PGlite) {
  await pg.exec(`
    truncate organizations, customer_order_links, subscriptions, notifications, tracking_pages, organization_policies cascade;
    insert into instagram_free_replies (organization_id, monthly_replies) values (null, 100);
    insert into organizations (id, name, slug, ai_credits_balance) values ('${ORG}', 'Demo Shop', 'demo', 0), ('${OTHER_ORG}', 'Rival', 'rival', 0);
    insert into customer_order_links (organization_id, status, public_workspace) values ('${ORG}', 'ACTIVE', 'demo'), ('${OTHER_ORG}', 'ACTIVE', 'rival');
    insert into storefront_settings (organization_id, store_name, published) values ('${ORG}', 'Demo Shop', true), ('${OTHER_ORG}', 'Rival', true);
    insert into subscriptions (organization_id, status, current_period_end) values ('${ORG}', 'ACTIVE', now() + interval '90 days'), ('${OTHER_ORG}', 'ACTIVE', now() + interval '90 days');
  `);
  for (const [org, ig] of [[ORG, "1784"], [OTHER_ORG, "1785"]]) {
    await pg.query(
      "insert into instagram_connections (organization_id, ig_user_id, username, encrypted_token, status, ai_on, token_issued_at) values ($1, $2, 'demoshop', $3, 'CONNECTED', true, now())",
      [org, ig, encryptSecret(`token-${ig}`)]
    );
  }
}

let made = 0;
export type NewProduct = { org?: string; price?: number; was?: number; stock?: number; cod?: boolean };

export async function addProduct(pg: PGlite, name: string, { org = ORG, price = 1499, was, stock = 5, cod = true }: NewProduct = {}): Promise<string> {
  made += 1;
  const { rows } = await pg.query<{ id: string }>("select public.create_inventory_product($1, $2, $3, $4, 200, true, $6, 0, $5) as id", [org, name, `SKU-${made}`, price, stock, cod]);
  await pg.query("update products set public_slug = $2, compare_at_price = $3 where id = $1", [rows[0].id, `item-${made}`, was ?? null]);
  return rows[0].id;
}

/** One product in several sizes, and colours when given. */
export async function addSizes(pg: PGlite, name: string, sizes: Array<[size: string, productId: string, colour?: string]>) {
  const colours = [...new Set(sizes.flatMap(([, , colour]) => colour ?? []))];
  const options = [{ name: "Size", values: [...new Set(sizes.map(([size]) => size))] }, ...(colours.length ? [{ name: "Colour", values: colours }] : [])];
  const { rows } = await pg.query<{ id: string }>("insert into product_groups (organization_id, name, options) values ($1, $2, $3::jsonb) returning id", [ORG, name, JSON.stringify(options)]);
  for (const [position, [Size, productId, Colour]] of sizes.entries()) {
    await pg.query("update products set group_id = $1, option_values = $2::jsonb, variant_position = $3 where id = $4", [
      rows[0].id, JSON.stringify({ Size, ...(Colour ? { Colour } : {}) }), position, productId,
    ]);
  }
}

export async function addCoupon(pg: PGlite, code: string, over: Record<string, unknown> = {}): Promise<string> {
  const row: Record<string, unknown> = { organization_id: ORG, code, discount_type: "PERCENT", value: 10, ...over };
  const keys = Object.keys(row);
  const { rows } = await pg.query<{ id: string }>(
    `insert into storefront_coupons (${keys.join(", ")}) values (${keys.map((_, index) => `$${index + 1}`).join(", ")}) returning id`,
    keys.map((key) => row[key])
  );
  return rows[0].id;
}

// ---------------------------------------------------------------- the AI

type Step = string | { tool: string; args?: Record<string, unknown> } | Error | (() => Promise<Step> | Step);
type Body = { messages: Array<{ role: string; content: string | null }>; temperature?: number; tool_choice?: string; model?: string };

/** Each call to the AI takes the next step: words, one tool call, a failure, or a function that gives one of these. */
export function scriptedChat(...steps: Step[]) {
  const bodies: Body[] = [];
  const chat: ChatFetch = async (body) => {
    bodies.push(structuredClone(body) as Body);
    let step = steps.shift();
    if (step === undefined) throw new Error("The AI was called more often than the test expects.");
    while (typeof step === "function") step = await step();
    if (step instanceof Error) throw step;
    const calls: ToolCall[] | undefined =
      typeof step === "string" ? undefined : [{ id: `call-${bodies.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }];
    return { choices: [{ message: { content: typeof step === "string" ? step : null, tool_calls: calls } }], usage: { prompt_tokens: 100, completion_tokens: 10 }, model: "test-model" };
  };
  return { chat, bodies };
}

// ---------------------------------------------------------------- Meta

export type Sent = { account: string; to: string; text?: string; cards?: Array<{ title: string; subtitle?: string }> };
type Answer = { status?: number; code?: number; subcode?: number } | "lost" | (() => Promise<void> | void);

/** Takes every request to Meta. Answers are used in order; without one the message is delivered. */
export function pretendMeta() {
  const sent: Sent[] = [];
  const answers: Answer[] = [];
  const fetch = async (url: string, init: { body?: string }) => {
    const account = /\/v27\.0\/(\d+)\/messages$/.exec(url)?.[1];
    if (!account) throw new Error("Unexpected request in a test.");
    const body = JSON.parse(init.body ?? "{}");
    sent.push({
      account,
      to: body.recipient.id,
      ...(body.message.text ? { text: body.message.text } : {}),
      ...(body.message.attachment ? { cards: body.message.attachment.payload.elements } : {}),
    });
    const answer = answers.shift();
    if (answer === "lost") throw new TypeError("fetch failed");
    if (typeof answer === "function") await answer();
    else if (answer) return new Response(JSON.stringify({ error: { code: answer.code, error_subcode: answer.subcode } }), { status: answer.status ?? 400 });
    return new Response(JSON.stringify({ message_id: `mid-${sent.length}-${Math.random()}` }));
  };
  return { sent, answers, fetch };
}
