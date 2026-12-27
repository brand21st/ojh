import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { registerDevice } from "@/modules/mobile/devices";

it("saves which sign-in the phone is using", async () => {
  const upsert = vi.fn(async () => ({ error: null }));
  const admin = { from: () => ({ upsert }) } as unknown as SupabaseClient;
  await registerDevice(
    admin,
    { userId: "u", organizationId: "o" },
    { deviceId: "d", platform: "android", sound: true, vibrate: true },
    "s1"
  );
  expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ device_id: "d", session_id: "s1" }), { onConflict: "device_id" });
});
