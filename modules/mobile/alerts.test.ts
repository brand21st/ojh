import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { sendDueOrderAlerts } from "@/modules/mobile/alerts";
import type { SendResult } from "@/modules/mobile/fcm";
import type { AlertMessage } from "@/modules/mobile/message";

const phone = (id: string, user: string) => ({ id, organization_id: "org", user_id: user, push_token: `token-${id}`, sound: true, vibrate: true, quiet_from: null, quiet_to: null });

function fakeAdmin(orders = 1) {
  const updates: Array<{ table: string; values: Record<string, unknown>; ids: string[] }> = [];
  const rows: Record<string, unknown[]> = {
    mobile_devices: [phone("d1", "owner"), phone("d2", "blocked")],
    organization_members: [
      { organization_id: "org", user_id: "owner", role: "OWNER" },
      { organization_id: "org", user_id: "blocked", role: "OPERATOR", revoked_permissions: ["orders.read"] },
    ],
    orders: Array.from({ length: orders }, (_, i) => ({ id: `o${i}`, order_number: `#${i}`, total_amount: 10, payment_status: "COD", customers: { name: "A" }, shipping_address: [{ city: "Kochi" }] })),
  };
  const admin = {
    rpc: async () => ({ data: Array.from({ length: orders }, (_, i) => ({ id: `a${i}`, organization_id: "org", order_id: `o${i}` })), error: null }),
    from(table: string) {
      let values: Record<string, unknown> | null = null;
      const query: Record<string, unknown> = {
        select: () => query, eq: () => query, not: () => query,
        update: (next: Record<string, unknown>) => { values = next; return query; },
        in: (_column: string, ids: string[]) => { if (values) updates.push({ table, values, ids }); return query; },
        then: (resolve: (value: unknown) => unknown) => resolve({ data: rows[table] ?? [], error: null }),
      };
      return query;
    },
  };
  return { admin: admin as unknown as SupabaseClient, updates };
}

describe("sending due order alerts", () => {
  it("alerts only members who can see orders, once for a group", async () => {
    const { admin, updates } = fakeAdmin(3);
    const send = vi.fn(async (message: AlertMessage): Promise<SendResult> => (message ? "sent" : "retry"));
    expect(await sendDueOrderAlerts(admin, send)).toEqual({ alerts: 3, sent: 1, failed: 0 });
    expect(send.mock.calls[0][0]).toMatchObject({ token: "token-d1", notification: { title: "3 new orders" } });
    expect(updates).toEqual([{ table: "mobile_order_alerts", values: { sent_at: expect.any(String) }, ids: ["a0", "a1", "a2"] }]);
  });
  it("forgets a phone that uninstalled the app", async () => {
    const { admin, updates } = fakeAdmin();
    await sendDueOrderAlerts(admin, async () => "gone");
    expect(updates.find((row) => row.table === "mobile_devices")).toMatchObject({ values: { push_token: null }, ids: ["d1"] });
  });
  it("keeps the alert for another try when nobody got it", async () => {
    const { admin, updates } = fakeAdmin();
    expect(await sendDueOrderAlerts(admin, async () => { throw new Error("offline"); })).toMatchObject({ sent: 0, failed: 1 });
    expect(updates).toEqual([]);
  });
});
