/**
 * Demo books for the AI Accountant on a LOCAL Supabase. Reads .env.staging.local only and
 * refuses any host other than localhost or 127.0.0.1. All names and numbers are made up.
 *
 *   npx tsx scripts/seed-accountant-demo.mts
 *
 * Two workspaces, one login each:
 *   mixed  3,200 parcels over the last 90 days, about 75 products, with returns of every kind
 *   busy   3,100 parcels inside last month, about 640 products
 *
 * Row ids and choices come from fixed numbers and rows that already exist are left alone, so
 * running it again adds nothing. Dates count back from the first run.
 * The password is generated once and kept in .env.staging.local as ACCOUNTANT_DEMO_PASSWORD.
 */
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { parseDotEnvFile } from "../lib/env/staging-isolation.ts";

const ENV_FILE = new URL("../.env.staging.local", import.meta.url);
const PASSWORD_KEY = "ACCOUNTANT_DEMO_PASSWORD";
const DAY_MS = 86_400_000;
const IST_MS = 5.5 * 3_600_000;
const BATCH = 500;

type Row = Record<string, unknown>;
type Product = { title: string; variantId?: string; sku?: string; variant?: string; price: number };
type Kind = "sent" | "on_the_way" | "back" | "back_late" | "back_late_scan" | "back_no_scan" | "cancelled" | "failed" | "waiting";
type Workspace = {
  key: "mixed" | "busy";
  name: string;
  email: string;
  parcels: number;
  rareProducts: number;
  /** Days before now of the first and last booking. */
  window: { from: number; to: number };
  gstin: string | null;
};

const STATES = ["Karnataka", "Kerala", "Tamil Nadu", "Maharashtra", "Delhi", "West Bengal", "Gujarat", "Uttar Pradesh"];

const env = parseDotEnvFile(readFileSync(ENV_FILE, "utf8"));
const url = env.get("NEXT_PUBLIC_SUPABASE_URL") ?? "";
const host = URL.canParse(url) ? new URL(url).hostname : "";
console.log(`Target: ${host || "(none)"}`);
if (host !== "localhost" && host !== "127.0.0.1") {
  console.error("STOP: this script only writes to localhost or 127.0.0.1.");
  process.exit(1);
}
const supabase = createClient(url, env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** The same id for the same words, every run. */
function idFor(...parts: Array<string | number>) {
  const hex = createHash("sha256").update(["accountant-demo", ...parts].join(":")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Repeatable random numbers from 0 up to 1 (mulberry32). */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Adds the rows that are not there yet. */
async function insertMissing(table: string, rows: Row[], onConflict = "id") {
  for (let start = 0; start < rows.length; start += BATCH) {
    const { error } = await supabase.from(table).upsert(rows.slice(start, start + BATCH), { onConflict, ignoreDuplicates: true });
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

/** 15 main products (variant id, SKU only, name only; some in two sizes), then rare ones. */
function productList(rare: number): Product[] {
  const products: Product[] = [];
  for (let n = 1; n <= 15; n += 1) {
    const price = 199 + n * 50;
    if (n <= 5) {
      for (const size of ["M", "L"]) products.push({ title: `Demo Kurta ${n}`, variantId: `9900${n}${size === "M" ? 1 : 2}`, sku: `KUR-${n}-${size}`, variant: size, price });
    } else if (n <= 10) products.push({ title: `Demo Soap Set ${n}`, sku: `SOAP-${n}`, price });
    else for (const size of ["Small", "Large"]) products.push({ title: `Demo Jar ${n}`, variant: size, price });
  }
  for (let n = 1; n <= rare; n += 1) {
    const product: Product = { title: `Demo Rare Item ${n}`, price: 99 + (n % 40) * 20 };
    if (n % 3 === 0) product.variantId = `8800${n}`;
    else if (n % 3 === 1) product.sku = `RARE-${n}`;
    products.push(product);
  }
  return products;
}

function kindOf(roll: number, ageDays: number): Kind {
  if (roll < 0.03) return "cancelled";
  if (roll < 0.04) return "failed";
  if (roll < 0.045) return "waiting";
  if (roll < 0.125 && ageDays > 13) return "back";
  if (roll < 0.155 && ageDays > 65) return "back_late";
  if (roll < 0.175 && ageDays > 65) return "back_late_scan";
  if (roll < 0.18 && ageDays > 20) return "back_no_scan";
  return ageDays > 10 ? "sent" : "on_the_way";
}

const iso = (ms: number) => new Date(ms).toISOString();

function parcelRow(kind: Kind, bookedMs: number, random: () => number, now: number): Row {
  const back = (days: number, seenDays = days) => ({
    status: "RTO",
    booked_at: iso(bookedMs),
    rto_initiated_at: iso(Math.min(bookedMs + days * DAY_MS, now)),
    updated_at: iso(Math.min(bookedMs + seenDays * DAY_MS, now)),
  });
  const days = Math.floor(random() * 6);
  switch (kind) {
    case "back":
      return back(6 + days);
    case "back_late":
      return back(38 + days * 4);
    case "back_late_scan":
      return back(8 + days, 45 + days);
    case "back_no_scan":
      return { ...back(12 + days), rto_initiated_at: null };
    case "cancelled":
      return { status: "CANCELLED", booked_at: iso(bookedMs), rto_initiated_at: null, updated_at: iso(bookedMs) };
    case "failed":
      return { status: random() < 0.5 ? "FAILED" : "RECOVERY_REQUIRED", booked_at: null, rto_initiated_at: null, updated_at: iso(bookedMs) };
    case "waiting":
      return { status: "DRAFT", booked_at: null, rto_initiated_at: null, updated_at: iso(bookedMs) };
    default: {
      const moving = ["BOOKED", "LABEL_READY", "IN_TRANSIT", "OUT_FOR_DELIVERY", "NDR"];
      const status = kind === "sent" ? "DELIVERED" : moving[Math.floor(random() * moving.length)]!;
      return { status, booked_at: iso(bookedMs), rto_initiated_at: null, updated_at: iso(Math.min(bookedMs + 6 * DAY_MS, now)) };
    }
  }
}

function buildOrders(workspace: Workspace, organizationId: string, now: number) {
  const random = randomFrom(workspace.key === "mixed" ? 20_261 : 20_262);
  const products = productList(workspace.rareProducts);
  const main = products.length - workspace.rareProducts;
  const tables = { customers: [] as Row[], addresses: [] as Row[], orders: [] as Row[], order_line_items: [] as Row[], shipments: [] as Row[] };
  const { from, to } = workspace.window;
  const own = { organization_id: organizationId };

  for (let n = 1; tables.shipments.length < workspace.parcels; n += 1) {
    const id = (what: string, part = 0) => idFor(workspace.key, what, n, part);
    // Every rare product is sold at least once; after that about one order in eight has one.
    const pick = () => products[random() < 0.12 ? main + Math.floor(random() * workspace.rareProducts) : Math.floor(random() * main)]!;
    const items = [n <= workspace.rareProducts ? products[main + n - 1]! : pick()];
    if (random() < 0.15) {
      const second = pick();
      if (second !== items[0]) items.push(second);
    }

    const free = random() < 0.015;
    const quantities = items.map(() => (random() < 0.12 ? 2 : 1));
    const subtotal = free ? 0 : items.reduce((sum, item, i) => sum + item.price * quantities[i]!, 0);
    const shipping = !free && random() < 0.4 ? 50 : 0;
    const tax = !free && random() < 0.2 ? Math.round((subtotal / 21) * 100) / 100 : 0;
    const total = subtotal + shipping;
    const cod = !free && random() < 0.6;

    const age = to + random() * (from - to);
    const bookedMs = now - age * DAY_MS;
    // Every 60th order goes out in two parcels 32 days apart, so in different months.
    const split = n % 60 === 0 && age - 32 >= to && tables.shipments.length + 2 <= workspace.parcels;
    const parcels: Array<{ kind: Kind; bookedMs: number }> = split
      ? [
          { kind: n % 180 === 60 ? "sent" : "back", bookedMs },
          { kind: n % 180 === 0 ? "sent" : "back", bookedMs: bookedMs + 32 * DAY_MS },
        ]
      : [{ kind: kindOf(random(), age), bookedMs }];

    const orderedAt = iso(bookedMs - DAY_MS / 2);
    const state = n % 45 === 0 ? ["Unknown", "Not given"][n % 2]! : STATES[Math.floor(random() * STATES.length)]!;
    const name = `Demo Customer ${n}`;
    tables.customers.push({ id: id("customer"), ...own, name, phone: "9000000000", created_at: orderedAt });
    tables.addresses.push({
      id: id("address"), ...own, customer_id: id("customer"), name, phone: "9000000000",
      line1: `${n} Demo Street`, city: "Demo Town", state, pincode: "560001", created_at: orderedAt,
    });
    tables.orders.push({
      id: id("order"), ...own, source: "MANUAL", order_number: `DEMO-${n}`, customer_id: id("customer"), shipping_address_id: id("address"),
      subtotal, shipping_amount: shipping, tax_amount: tax, total_amount: total, payment_status: cod ? "COD" : "PAID", cod_amount: cod ? total : 0,
      status: "BOOKED", created_at: orderedAt, updated_at: orderedAt,
    });
    items.forEach((item, i) => {
      // Shops write the same name or SKU in different letter case; it is still one product.
      const shout = item.variantId ? false : n % 7 === 0;
      tables.order_line_items.push({
        id: id("line", i), ...own, order_id: id("order"), title: shout ? item.title.toUpperCase() : item.title,
        sku: (shout ? item.sku?.toLowerCase() : item.sku) ?? null, variant: item.variant ?? null, shopify_variant_id: item.variantId ?? null,
        quantity: quantities[i], unit_price: free ? 0 : item.price, created_at: orderedAt,
      });
    });
    parcels.forEach((parcel, i) => {
      const barcode = `XX${String(n * 10 + i).padStart(9, "0")}ZZ`;
      tables.shipments.push({
        id: id("parcel", i), ...own, order_id: id("order"), customer_id: id("customer"), shipping_address_id: id("address"),
        payment_mode: cod ? "COD" : "PREPAID", cod_amount: cod && i === 0 ? total : 0, weight_grams: 500, barcode, tracking_number: barcode,
        tariff_amount: n % 25 === 0 ? null : 40 + Math.floor(random() * 60), created_at: orderedAt,
        ...parcelRow(parcel.kind, parcel.bookedMs, random, now),
      });
    });
  }
  return tables;
}

async function seedLogin(workspace: Workspace, organizationId: string, password: string) {
  const { data: member } = await supabase.from("organization_members").select("user_id").eq("organization_id", organizationId).maybeSingle();
  let userId = member?.user_id as string | undefined;
  if (!userId) {
    const { data: profile } = await supabase.from("profiles").select("id").eq("email", workspace.email).maybeSingle();
    userId = profile?.id as string | undefined;
  }
  if (userId) {
    const { error } = await supabase.auth.admin.updateUserById(userId, { password });
    if (error) throw new Error(`login: ${error.message}`);
  } else {
    const { data, error } = await supabase.auth.admin.createUser({ email: workspace.email, password, email_confirm: true, user_metadata: { full_name: "Demo Owner" } });
    if (error) throw new Error(`login: ${error.message}`);
    userId = data.user.id;
  }
  await insertMissing("organization_members", [{ organization_id: organizationId, user_id: userId, role: "OWNER" }], "organization_id,user_id");
  const { error } = await supabase
    .from("profiles")
    .upsert({ id: userId, email: workspace.email, full_name: "Demo Owner", active_organization_id: organizationId }, { onConflict: "id" });
  if (error) throw new Error(`profiles: ${error.message}`);
}

async function seedWorkspace(workspace: Workspace, password: string, now: number) {
  const organizationId = idFor(workspace.key, "workspace");
  const own = { organization_id: organizationId };
  const yearEnd = iso(now + 365 * DAY_MS);
  await insertMissing("organizations", [{ id: organizationId, name: workspace.name, slug: `accountant-demo-${workspace.key}`, city: "Demo Town", state: "Karnataka", pincode: "560001" }]);
  await seedLogin(workspace, organizationId, password);

  const { data: plan, error } = await supabase.from("plans").select("id").eq("slug", "business").single();
  if (error) throw new Error(`plans: ${error.message}`);
  await insertMissing("subscriptions", [
    { id: idFor(workspace.key, "subscription"), ...own, plan_id: plan.id, billing_cycle: "yearly", status: "ACTIVE", started_at: iso(now), current_period_start: iso(now), current_period_end: yearEnd },
  ]);
  await insertMissing(
    "organization_entitlements",
    [{ ...own, addon_slug: "ai-accountant", status: "ACTIVE", access_mode: "FULL", current_period_start: iso(now), current_period_end: yearEnd }],
    "organization_id,addon_slug"
  );
  await insertMissing("accounting_settings", [{ ...own, gst_registered: Boolean(workspace.gstin), setup_completed: true }], "organization_id");
  if (workspace.gstin) {
    await insertMissing("gst_registrations", [
      { id: idFor(workspace.key, "gst"), ...own, gstin: workspace.gstin, legal_name: workspace.name, state_code: workspace.gstin.slice(0, 2), effective_from: "2026-04-01" },
    ]);
  }

  const tables = buildOrders(workspace, organizationId, now);
  const counts: Record<string, number> = {};
  for (const [table, rows] of Object.entries(tables)) {
    await insertMissing(table, rows);
    const { count, error: countError } = await supabase.from(table).select("id", { count: "exact", head: true }).eq("organization_id", organizationId);
    if (countError) throw new Error(`${table}: ${countError.message}`);
    counts[table] = count ?? 0;
  }
  console.log(JSON.stringify({ workspace: workspace.key, organizationId, email: workspace.email, counts }));
}

/** Last month in IST, as days before now. */
function lastMonth(now: number) {
  const ist = new Date(now + IST_MS);
  const start = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1) - IST_MS;
  const end = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_MS;
  return { from: (now - start) / DAY_MS, to: (now - end) / DAY_MS + 0.001 };
}

let password = env.get(PASSWORD_KEY);
if (!password) {
  password = randomBytes(18).toString("base64url");
  appendFileSync(ENV_FILE, `\n${PASSWORD_KEY}=${password}\n`);
}
const now = Date.now();
await seedWorkspace(
  { key: "mixed", name: "Demo Mixed Store", email: "accountant-mixed@example.test", parcels: 3200, rareProducts: 60, window: { from: 90, to: 0.01 }, gstin: "29AAAAA0000A1Z5" },
  password,
  now
);
await seedWorkspace(
  { key: "busy", name: "Demo Busy Store", email: "accountant-busy@example.test", parcels: 3100, rareProducts: 630, window: lastMonth(now), gstin: null },
  password,
  now
);
console.log("Done. The password is in .env.staging.local as ACCOUNTANT_DEMO_PASSWORD.");
