export type AlertDevice = {
  sound: boolean;
  vibrate: boolean;
  quiet_from: number | null;
  quiet_to: number | null;
};

export type AlertOrder = {
  id: string;
  order_number: string;
  total_amount: number | string | null;
  payment_status: string | null;
  customerName: string | null;
  city: string | null;
};

/** Must match lib/alerts/channels.dart in the app: Android fixes sound and vibration per channel. */
export const ALERT_CHANNELS = {
  loud: "orders_sound_vibrate",
  sound: "orders_sound",
  vibrate: "orders_vibrate",
  silent: "orders_silent",
} as const;

export const ALERT_SOUND_ANDROID = "order_alert";
export const ALERT_SOUND_IOS = "order_alert.caf";

const INDIA_OFFSET_MINUTES = 330;

export function indiaMinuteOfDay(now: Date) {
  return (now.getUTCHours() * 60 + now.getUTCMinutes() + INDIA_OFFSET_MINUTES) % 1440;
}

export function inQuietHours(device: AlertDevice, now: Date) {
  const { quiet_from: from, quiet_to: to } = device;
  if (from == null || to == null || from === to) return false;
  const minute = indiaMinuteOfDay(now);
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

export function alertChannel(device: AlertDevice, now: Date) {
  if (inQuietHours(device, now)) return ALERT_CHANNELS.silent;
  if (device.sound) return device.vibrate ? ALERT_CHANNELS.loud : ALERT_CHANNELS.sound;
  return device.vibrate ? ALERT_CHANNELS.vibrate : ALERT_CHANNELS.silent;
}

function money(value: number | string | null) {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function alertText(orders: AlertOrder[]) {
  if (orders.length > 1) {
    return {
      title: `${orders.length} new orders`,
      body: `${orders.slice(0, 3).map((order) => order.order_number).join(", ")}${orders.length > 3 ? " and more" : ""}`,
    };
  }
  const [order] = orders;
  const payment = order.payment_status === "COD" ? "COD" : order.payment_status === "PAID" ? "Paid" : null;
  return {
    title: `New order ${order.order_number}`,
    body:
      [order.customerName, order.city, money(order.total_amount), payment].filter(Boolean).join(" · ") ||
      "Tap to check and book.",
  };
}

export function buildAlertMessage(token: string, device: AlertDevice, orders: AlertOrder[], now: Date) {
  const { title, body } = alertText(orders);
  const channel = alertChannel(device, now);
  const audible = channel === ALERT_CHANNELS.loud || channel === ALERT_CHANNELS.sound;
  const silent = channel === ALERT_CHANNELS.silent;
  return {
    token,
    notification: { title, body },
    data: { type: "new_order", count: String(orders.length), orderId: orders.length === 1 ? orders[0].id : "" },
    android: {
      priority: "HIGH",
      ttl: "3600s",
      notification: { channel_id: channel, ...(audible ? { sound: ALERT_SOUND_ANDROID } : {}) },
    },
    apns: {
      headers: { "apns-priority": "10" },
      payload: {
        aps: {
          ...(audible ? { sound: ALERT_SOUND_IOS } : {}),
          "interruption-level": silent ? "passive" : "active",
        },
      },
    },
  };
}

export type AlertMessage = ReturnType<typeof buildAlertMessage>;
