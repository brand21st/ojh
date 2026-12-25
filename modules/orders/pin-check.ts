import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { lookupPincodeStates } from "@/lib/india-post/pincode-directory";
import { indianStateKey } from "@/lib/india-post/state-match";
import { logError } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { isIndiaPostAcceptedStatus } from "@/modules/india-post/booking-status";

const ORDER_LIMIT = 50;
/** New PINs looked up per request. The page asks again for the rest. */
const LOOKUP_LIMIT = 10;
const LOOKUP_CONCURRENCY = 5;
const DAY_MS = 24 * 60 * 60_000;
/** The directory misses about 1 real PIN in 100, so "not found" is asked again much sooner. */
const RECHECK_MS = { found: 90 * DAY_MS, missing: DAY_MS };
/** After the directory stops answering, leave it alone this long. */
const PAUSE_MS = 5 * 60_000;

/** `states` is null while we have no answer for this PIN. Empty means the directory has no such PIN. */
export type PinStates = string[] | null;
export type PinWarning = { orderId: string; message: string };

type Address = { pincode?: string | null; state?: string | null; country?: string | null };
type SavedPin = { pincode: string; found: boolean; states: string[] | null; checked_at: string };

let pausedUntil = 0;

function isIndia(country?: string | null) {
  const value = String(country ?? "").trim().toUpperCase();
  return !value || value === "IN" || value === "IND" || value === "INDIA";
}

function plainPin(address: Address) {
  return String(address.pincode ?? "").replace(/\s/g, "");
}

/** The address can no longer change the parcel, so a warning would only be noise. */
const DONE_ORDER_STATUSES = new Set(["BOOKED", "SHIPPED", "IN_TRANSIT", "DELIVERED", "CANCELLED"]);
const VALID_PIN = /^[1-9]\d{5}$/;

/** What looks wrong with this address's PIN, or null. Advice only: nothing may block a booking on it. */
export function pinWarning(address: Address, states: PinStates): string | null {
  if (!isIndia(address.country)) return null;
  const pin = plainPin(address);
  if (!pin) return "PIN code is missing.";
  if (!VALID_PIN.test(pin)) return `PIN ${pin.slice(0, 12)} is not a valid 6-digit PIN code.`;
  if (!states) return null;
  if (!states.length) return `PIN ${pin} is not in the post office list. Please check it.`;
  const written = indianStateKey(address.state);
  const actual = states.map(indianStateKey);
  if (!written || actual.includes(null) || actual.includes(written)) return null;
  return `PIN ${pin} is in ${states.join(" / ")}, but the address says ${String(address.state).trim()}. Please check it.`;
}

function alreadyWithIndiaPost(row: { status?: string | null; shipments?: unknown }) {
  if (DONE_ORDER_STATUSES.has(String(row.status ?? "").toUpperCase())) return true;
  const shipments = (Array.isArray(row.shipments) ? row.shipments : [row.shipments]) as Array<{
    status?: string | null;
    booked_at?: string | null;
  } | null>;
  return shipments.some(
    (item) => item && item.status !== "CANCELLED" && (item.booked_at || isIndiaPostAcceptedStatus(item.status))
  );
}

/** Looks up new PINs and saves the answers. Stops early when the directory is not answering. */
async function lookUpAndSave(admin: SupabaseClient, pincodes: string[]) {
  const known = new Map<string, string[]>();
  const queue = [...pincodes];
  let silent = 0;
  await Promise.all(
    Array.from({ length: Math.min(LOOKUP_CONCURRENCY, queue.length) }, async () => {
      while (queue.length && silent < 3) {
        const pincode = queue.shift()!;
        const states = await lookupPincodeStates(pincode);
        if (states) known.set(pincode, states);
        else silent += 1;
      }
    })
  );
  if (silent >= 3) pausedUntil = Date.now() + PAUSE_MS;
  if (known.size) {
    const checked_at = new Date().toISOString();
    const { error } = await admin.from("pincode_directory").upsert(
      [...known].map(([pincode, states]) => ({ pincode, found: states.length > 0, states, checked_at })),
      { onConflict: "pincode" }
    );
    if (error) logError("pin check save failed", { error: error.message });
  }
  return known;
}

/** Warnings for unbooked orders. `pending` means some PINs are still to be looked up: ask again. */
export async function loadPinWarnings(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderIds: string[],
  admin: () => SupabaseClient = createAdminClient
): Promise<{ warnings: PinWarning[]; pending: boolean }> {
  const ids = [...new Set(orderIds.map((id) => id.trim()).filter(Boolean))].slice(0, ORDER_LIMIT);
  if (!ids.length) return { warnings: [], pending: false };
  const { data, error } = await supabase
    .from("orders")
    .select("id, status, shipping_address:addresses!shipping_address_id(pincode, state, country), shipments(status, booked_at)")
    .eq("organization_id", ctx.organizationId)
    .in("id", ids);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);

  const orders = (data ?? []).flatMap((row) => {
    const address = (Array.isArray(row.shipping_address) ? row.shipping_address[0] : row.shipping_address) as Address | null;
    return address && isIndia(address.country) && !alreadyWithIndiaPost(row) ? [{ id: String(row.id), address }] : [];
  });
  const pincodes = [...new Set(orders.map((order) => plainPin(order.address)).filter((pin) => VALID_PIN.test(pin)))];

  const states = new Map<string, string[]>();
  let pending = false;
  if (pincodes.length) {
    const client = admin();
    const saved = await client.from("pincode_directory").select("pincode, found, states, checked_at").in("pincode", pincodes);
    if (saved.error) {
      // Without saved answers every page view would ask the directory again, so ask nothing.
      logError("pin check read failed", { error: saved.error.message });
    } else {
      const now = Date.now();
      const fresh = new Set<string>();
      for (const row of (saved.data ?? []) as SavedPin[]) {
        states.set(row.pincode, row.found ? row.states ?? [] : []);
        if (now - Date.parse(row.checked_at) < (row.found ? RECHECK_MS.found : RECHECK_MS.missing)) fresh.add(row.pincode);
      }
      const wanted = pincodes.filter((pin) => !fresh.has(pin));
      if (wanted.length && now >= pausedUntil) {
        for (const [pin, value] of await lookUpAndSave(client, wanted.slice(0, LOOKUP_LIMIT))) states.set(pin, value);
        pending = wanted.length > LOOKUP_LIMIT && Date.now() >= pausedUntil;
      }
    }
  }

  const warnings = orders.flatMap(({ id, address }) => {
    const message = pinWarning(address, states.get(plainPin(address)) ?? null);
    return message ? [{ orderId: id, message }] : [];
  });
  return { warnings, pending };
}
