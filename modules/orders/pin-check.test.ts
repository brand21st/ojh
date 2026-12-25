import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { lookupPincodeStates } from "@/lib/india-post/pincode-directory";
import { loadPinWarnings, pinWarning } from "./pin-check";

vi.mock("@/lib/india-post/pincode-directory", () => ({ lookupPincodeStates: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

const ctx = { organizationId: "org-1" } as TenantContext;
const lookup = vi.mocked(lookupPincodeStates);

type Saved = { pincode: string; found: boolean; states: string[]; checked_at: string };

function order(id: string, pincode: string, state = "Kerala", extra: Record<string, unknown> = {}) {
  return { id, status: "READY", shipping_address: { pincode, state, country: "IN" }, shipments: [], ...extra };
}

function setup(orders: unknown[], saved: Saved[] = [], readError?: string) {
  const eq = vi.fn();
  const query = { select: () => query, eq: (...args: unknown[]) => (eq(...args), query), in: async () => ({ data: orders, error: null }) };
  const upsert = vi.fn<(rows: Saved[], options: unknown) => Promise<{ error: null }>>(async () => ({ error: null }));
  const admin = {
    from: () => ({
      select: () => ({ in: async () => (readError ? { data: null, error: { message: readError } } : { data: saved, error: null }) }),
      upsert,
    }),
  };
  const ids = (orders as Array<{ id: string }>).map((row) => row.id);
  return { eq, upsert, run: () => loadPinWarnings({ from: () => query } as never, ctx, ids, () => admin as never) };
}

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();

describe("pinWarning", () => {
  it.each([
    [{ pincode: "673001", state: "Kerala" }, ["Kerala"], null],
    [{ pincode: "673 001", state: "KL" }, ["Kerala"], null],
    [{ pincode: "673001", state: "Tamil Nadu" }, ["Kerala"], "PIN 673001 is in Kerala, but the address says Tamil Nadu. Please check it."],
    [{ pincode: "999999", state: "Kerala" }, [], "PIN 999999 is not in the post office list. Please check it."],
    [{ pincode: "67300", state: "Kerala" }, null, "PIN 67300 is not a valid 6-digit PIN code."],
    [{ pincode: "", state: "Kerala" }, null, "PIN code is missing."],
    // No answer, a state we cannot read, a border PIN, or an address abroad: say nothing.
    [{ pincode: "673001", state: "Tamil Nadu" }, null, null],
    [{ pincode: "673001", state: "Malabar" }, ["Kerala"], null],
    [{ pincode: "673001", state: "Tamil Nadu" }, ["Atlantis"], null],
    [{ pincode: "673001", state: "Karnataka" }, ["Kerala", "Karnataka"], null],
    [{ pincode: "SW1A 1AA", state: "London", country: "GB" }, null, null],
  ])("%j with %j", (address, states, expected) => {
    expect(pinWarning(address, states)).toBe(expected);
  });
});

describe("loadPinWarnings", () => {
  beforeEach(() => {
    lookup.mockReset();
  });

  it("looks each new PIN up once, saves only the PIN and states, and stays inside the workspace", async () => {
    lookup.mockImplementation(async (pin) => (pin === "999999" ? [] : ["Kerala"]));
    const { run, upsert, eq } = setup([order("a", "673001"), order("b", "673001", "Tamil Nadu"), order("c", "999999")]);
    const result = await run();
    expect(result.warnings.map((row) => row.orderId)).toEqual(["b", "c"]);
    expect(result.pending).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(eq).toHaveBeenCalledWith("organization_id", "org-1");
    expect(upsert.mock.calls[0][0]).toEqual([
      { pincode: "673001", found: true, states: ["Kerala"], checked_at: expect.any(String) },
      { pincode: "999999", found: false, states: [], checked_at: expect.any(String) },
    ]);
  });

  it("uses saved answers, and asks again about an old 'not found'", async () => {
    lookup.mockResolvedValue(["Telangana"]);
    const { run } = setup(
      [order("a", "673001", "Goa"), order("b", "500104", "Telangana")],
      [
        { pincode: "673001", found: true, states: ["Kerala"], checked_at: daysAgo(30) },
        { pincode: "500104", found: false, states: [], checked_at: daysAgo(2) },
      ]
    );
    expect((await run()).warnings.map((row) => row.orderId)).toEqual(["a"]);
    expect(lookup.mock.calls.map(([pin]) => pin)).toEqual(["500104"]);
  });

  it("skips booked, cancelled and foreign orders", async () => {
    const { run } = setup([
      order("a", "999999", "Kerala", { shipments: [{ status: "BOOKED" }] }),
      order("b", "999999", "Kerala", { shipments: [{ status: "FAILED", booked_at: daysAgo(1) }] }),
      order("c", "999999", "Kerala", { status: "CANCELLED" }),
      order("d", "999999", "Kerala", { shipping_address: { pincode: "10001", state: "NY", country: "US" } }),
    ]);
    expect(await run()).toEqual({ warnings: [], pending: false });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("asks the page to come back when there are more new PINs than one request looks up", async () => {
    lookup.mockResolvedValue(["Kerala"]);
    const { run } = setup(Array.from({ length: 14 }, (_, index) => order(`o${index}`, String(673001 + index))));
    expect((await run()).pending).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(10);
  });

  it("asks nothing and warns about nothing when saved answers cannot be read", async () => {
    const { run } = setup([order("a", "999999")], [], "relation does not exist");
    expect(await run()).toEqual({ warnings: [], pending: false });
    expect(lookup).not.toHaveBeenCalled();
  });

  // Last: it pauses lookups for this process.
  it("shows nothing and stops asking when the directory is down", async () => {
    lookup.mockResolvedValue(null);
    const { run, upsert } = setup(Array.from({ length: 14 }, (_, index) => order(`o${index}`, String(673001 + index))));
    expect(await run()).toEqual({ warnings: [], pending: false });
    const asked = lookup.mock.calls.length;
    expect(asked).toBeLessThanOrEqual(7);
    expect(upsert).not.toHaveBeenCalled();
    await run();
    expect(lookup).toHaveBeenCalledTimes(asked);
  });
});
