import type { SupabaseClient } from "@supabase/supabase-js";
import { emptyFacts, type OnboardingFacts, type WelcomeAnswers } from "@/modules/onboarding/steps";

const BOOKED_STATUSES = [
  "BOOKED",
  "LABEL_PENDING",
  "LABEL_READY",
  "MANIFEST_PENDING",
  "MANIFEST_READY",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "RTO",
];
const IN_FLIGHT_STATUSES = ["QUEUED", "BOOKING"];

type CountQuery = PromiseLike<{ count: number | null; error: unknown }>;

async function count(query: CountQuery) {
  const { count: value, error } = await query;
  return error ? 0 : (value ?? 0);
}

/**
 * Reads only what is needed to evaluate steps, with the service role, always filtered by
 * organizationId. Encrypted credentials are reduced to booleans here and never returned.
 */
export async function loadOnboardingFacts(
  admin: SupabaseClient,
  organizationId: string,
  welcomeAnswers: WelcomeAnswers | null
): Promise<OnboardingFacts> {
  const facts = emptyFacts();
  facts.welcomeAnswers = welcomeAnswers;
  const org = organizationId;
  const head = { count: "exact" as const, head: true };

  const [orgRow, connection, ranges, shopify, ...counts] = await Promise.all([
    admin.from("organizations").select("phone, line1, city, state, pincode").eq("id", org).maybeSingle(),
    admin
      .from("india_post_connections")
      .select("status, last_error, encrypted_username, encrypted_password, bulk_customer_id, contract_id")
      .eq("organization_id", org)
      .maybeSingle(),
    admin
      .from("barcode_ranges")
      .select("next_number, end_number")
      .eq("organization_id", org)
      .eq("is_active", true)
      .limit(100),
    admin
      .from("shopify_connections")
      .select("status, updated_at")
      .eq("organization_id", org)
      .order("updated_at", { ascending: false })
      .limit(5),
    // Booking uses any pickup location, default or not.
    count(admin.from("pickup_locations").select("id", head).eq("organization_id", org)),
    count(
      admin.from("india_post_contracts").select("id", head).eq("organization_id", org).eq("is_active", true)
    ),
    count(admin.from("shipments").select("id", head).eq("organization_id", org).in("status", BOOKED_STATUSES)),
    count(admin.from("shipments").select("id", head).eq("organization_id", org).in("status", IN_FLIGHT_STATUSES)),
    count(admin.from("labels").select("id", head).eq("organization_id", org).eq("status", "READY")),
    count(admin.from("labels").select("id", head).eq("organization_id", org).eq("status", "PENDING")),
    count(admin.from("organization_invites").select("id", head).eq("organization_id", org)),
    count(admin.from("organization_members").select("user_id", head).eq("organization_id", org)),
  ]);

  const [pickups, contracts, booked, inFlight, labelsReady, labelsPending, invites, members] = counts;

  const o = (orgRow.data ?? {}) as Record<string, string | null>;
  facts.orgPhone = Boolean(o.phone?.trim());
  facts.orgAddressFields = ["line1", "city", "state", "pincode"].filter((k) => Boolean(o[k]?.trim())).length;
  facts.hasPickup = pickups > 0;

  const c = (connection.data ?? null) as Record<string, string | null> | null;
  facts.indiaPost = {
    status: c?.status ?? null,
    hasCredentials: Boolean(c?.encrypted_username && c?.encrypted_password),
    hasError: Boolean(c?.last_error?.trim()),
    hasCustomerId: Boolean(c?.bulk_customer_id?.trim()),
    hasContractId: Boolean(c?.contract_id?.trim()),
    activeContracts: contracts,
  };

  const rangeRows = (ranges.data ?? []) as Array<{ next_number: number | string; end_number: number | string }>;
  facts.barcode = {
    activeRanges: rangeRows.length,
    usableRanges: rangeRows.filter((r) => Number(r.next_number) <= Number(r.end_number)).length,
  };

  const shops = (shopify.data ?? []) as Array<{ status: string | null }>;
  const connected = shops.find((s) => s.status === "CONNECTED");
  facts.shopify = { status: connected?.status ?? shops[0]?.status ?? null };

  facts.shipments = { booked, inFlight };
  facts.labels = { ready: labelsReady, pending: labelsPending };
  facts.team = { invites, members: Math.max(members, 1) };
  return facts;
}
