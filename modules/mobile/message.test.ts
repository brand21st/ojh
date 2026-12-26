import { describe, expect, it } from "vitest";
import { ALERT_CHANNELS, alertChannel, alertText, buildAlertMessage, inQuietHours, type AlertOrder } from "@/modules/mobile/message";
import { registerDeviceSchema } from "@/modules/mobile/schema";

const device = { sound: true, vibrate: true, quiet_from: null as number | null, quiet_to: null as number | null };
const order = (n: number): AlertOrder => ({ id: `id-${n}`, order_number: `#${n}`, total_amount: 1850, payment_status: "COD", customerName: "Anjali", city: "Kochi" });
// 18:00 UTC is 23:30 in India.
const night = new Date("2026-12-25T18:00:00Z");
const noon = new Date("2026-12-25T06:30:00Z");

describe("order alert message", () => {
  it("describes one order", () => {
    expect(alertText([order(1042)])).toEqual({ title: "New order #1042", body: "Anjali · Kochi · ₹1,850 · COD" });
  });
  it("groups orders that arrive together", () => {
    expect(alertText([1, 2, 3, 4].map(order))).toEqual({ title: "4 new orders", body: "#1, #2, #3 and more" });
  });
  it("opens the order only when there is one", () => {
    expect(buildAlertMessage("t", device, [order(1)], noon).data.orderId).toBe("id-1");
    expect(buildAlertMessage("t", device, [order(1), order(2)], noon).data.orderId).toBe("");
  });
  it("follows the phone's sound and vibration choice", () => {
    expect(alertChannel(device, noon)).toBe(ALERT_CHANNELS.loud);
    expect(alertChannel({ ...device, vibrate: false }, noon)).toBe(ALERT_CHANNELS.sound);
    expect(alertChannel({ ...device, sound: false }, noon)).toBe(ALERT_CHANNELS.vibrate);
  });
  it("stays silent in quiet hours that cross midnight, India time", () => {
    const quiet = { ...device, quiet_from: 22 * 60, quiet_to: 7 * 60 };
    expect(inQuietHours(quiet, night)).toBe(true);
    expect(inQuietHours(quiet, noon)).toBe(false);
    const message = buildAlertMessage("t", quiet, [order(1)], night);
    expect(message.android.notification).toEqual({ channel_id: ALERT_CHANNELS.silent });
    expect(message.apns.payload.aps).not.toHaveProperty("sound");
  });
  it("needs both ends of quiet hours", () => {
    const base = { deviceId: "10000000-0000-4000-8000-000000000001", platform: "android" };
    expect(registerDeviceSchema.safeParse({ ...base, quietFrom: 0 }).success).toBe(false);
    expect(registerDeviceSchema.safeParse({ ...base, quietFrom: 0, quietTo: 60 }).success).toBe(true);
  });
});
