import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueueWatiNotify = vi.fn();
const enqueueVachatNotify = vi.fn();
const syncShopifyOrderStage = vi.fn();
const getAutomationSettings = vi.fn(async () => ({ autoShopifyFulfillment: true }));

vi.mock("@/modules/wati/send", () => ({
  enqueueWatiNotify: (...args: unknown[]) => enqueueWatiNotify(...args),
}));
vi.mock("@/modules/vachat/send", () => ({
  enqueueVachatNotify: (...args: unknown[]) => enqueueVachatNotify(...args),
}));
vi.mock("@/modules/shopify/orders", () => ({
  syncShopifyOrderStage: (...args: unknown[]) => syncShopifyOrderStage(...args),
}));
vi.mock("@/modules/automation/service", () => ({
  getAutomationSettings: (...args: unknown[]) => getAutomationSettings(...args),
}));
vi.mock("@/lib/notifications/order-stage", () => ({
  insertOrderStageNotification: vi.fn(async () => undefined),
}));
vi.mock("@/modules/vachat/knowledge", () => ({
  scheduleMerchantKnowledgeSync: vi.fn(),
}));

import {
  enqueueTrackingStageSideEffects,
  shouldEnqueueTrackingStageSideEffects,
} from "@/modules/india-post/tracking-effects";

describe("tracking side effects isolation", () => {
  beforeEach(() => {
    enqueueWatiNotify.mockReset();
    enqueueVachatNotify.mockReset();
    syncShopifyOrderStage.mockReset();
  });

  it("does not create Shopify fulfillment for OFD-after-NDR in_transit WhatsApp", async () => {
    await enqueueTrackingStageSideEffects({} as never, {
      organizationId: "org-a",
      shipmentId: "ship-a",
      orderId: "order-a",
      orderStatus: null,
      events: ["in_transit"],
    });
    expect(enqueueWatiNotify).toHaveBeenCalledWith({}, "org-a", "in_transit", {
      shipmentId: "ship-a",
      orderId: "order-a",
    });
    expect(enqueueVachatNotify).toHaveBeenCalled();
    expect(syncShopifyOrderStage).not.toHaveBeenCalled();
  });

  it("still fulfills Shopify on first true in_transit order status", async () => {
    await enqueueTrackingStageSideEffects({} as never, {
      organizationId: "org-a",
      shipmentId: "ship-a",
      orderId: "order-a",
      orderStatus: "IN_TRANSIT",
      events: ["in_transit"],
    });
    expect(syncShopifyOrderStage).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ stage: "in_transit", orderId: "order-a" })
    );
  });

  it("does not enqueue effects when a sync inserted no new carrier events", () => {
    expect(
      shouldEnqueueTrackingStageSideEffects({
        eventsInserted: 0,
        orderStatus: "IN_TRANSIT",
        whatsappEvents: ["in_transit"],
      })
    ).toBe(false);
    expect(
      shouldEnqueueTrackingStageSideEffects({
        eventsInserted: 1,
        orderStatus: "IN_TRANSIT",
        whatsappEvents: ["in_transit"],
      })
    ).toBe(true);
    expect(
      shouldEnqueueTrackingStageSideEffects({
        inserted: false,
        orderStatus: "DELIVERED",
        whatsappEvents: ["delivered"],
      })
    ).toBe(false);
  });

  it("does not enqueue Shopify or invent NDR WhatsApp when no transit/delivery events exist", async () => {
    await enqueueTrackingStageSideEffects({} as never, {
      organizationId: "org-a",
      shipmentId: "ship-a",
      orderId: "order-a",
      orderStatus: null,
      events: [],
    });
    expect(enqueueWatiNotify).not.toHaveBeenCalled();
    expect(syncShopifyOrderStage).not.toHaveBeenCalled();
  });

  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const enqueue = (notices: Array<{ event: "in_transit" | "delivered"; eventCode: string; occurredAt: string }>) =>
    enqueueTrackingStageSideEffects({} as never, {
      organizationId: "org-a",
      shipmentId: "ship-a",
      orderId: "order-a",
      orderStatus: null,
      events: [...new Set(notices.map((notice) => notice.event))],
      notices,
    });

  it("sends one WhatsApp for the newest scan when a sync brings several", async () => {
    const newest = hoursAgo(1);
    await enqueue([
      { event: "in_transit", eventCode: "Item bagged", occurredAt: hoursAgo(5) },
      { event: "in_transit", eventCode: "Bag Received", occurredAt: newest },
      { event: "in_transit", eventCode: "Item Dispatched", occurredAt: hoursAgo(3) },
    ]);
    for (const send of [enqueueVachatNotify, enqueueWatiNotify]) {
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({}, "org-a", "in_transit", expect.objectContaining({ eventCode: "Bag Received", occurredAt: newest }));
    }
  });

  it("sends nothing when the sync only brings old scans", async () => {
    await enqueue([
      { event: "in_transit", eventCode: "Bag Received", occurredAt: hoursAgo(200) },
      { event: "delivered", eventCode: "ITEM_DELIVERED", occurredAt: hoursAgo(30) },
    ]);
    expect(enqueueVachatNotify).not.toHaveBeenCalled();
    expect(enqueueWatiNotify).not.toHaveBeenCalled();
  });

  it("keeps the delivered message over other scans in the same sync", async () => {
    await enqueue([
      { event: "delivered", eventCode: "ITEM_DELIVERED", occurredAt: hoursAgo(2) },
      { event: "in_transit", eventCode: "Bag Received", occurredAt: hoursAgo(1) },
    ]);
    expect(enqueueVachatNotify).toHaveBeenCalledTimes(1);
    expect(enqueueVachatNotify).toHaveBeenCalledWith({}, "org-a", "delivered", expect.anything());
  });
});
