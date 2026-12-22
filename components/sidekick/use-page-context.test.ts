import { describe, expect, it } from "vitest";
import { pageContextFor } from "@/components/sidekick/use-page-context";

describe("pageContextFor", () => {
  it("reads an order page as an order entity", () => {
    expect(pageContextFor("/dashboard/orders/ord_123")).toEqual({
      path: "/dashboard/orders/ord_123",
      entityType: "order",
      entityId: "ord_123",
    });
  });

  it("reads shipment and manifest pages as entities", () => {
    expect(pageContextFor("/dashboard/shipments/0b7a-11")).toEqual({
      path: "/dashboard/shipments/0b7a-11",
      entityType: "shipment",
      entityId: "0b7a-11",
    });
    expect(pageContextFor("/dashboard/manifests/m1")).toEqual({
      path: "/dashboard/manifests/m1",
      entityType: "manifest",
      entityId: "m1",
    });
  });

  it("sends a plain dashboard path without an entity", () => {
    expect(pageContextFor("/dashboard/wallet")).toEqual({ path: "/dashboard/wallet" });
    expect(pageContextFor("/dashboard")).toEqual({ path: "/dashboard" });
  });

  it("does not treat sub-pages like new or settings as entities", () => {
    expect(pageContextFor("/dashboard/orders/new")).toEqual({ path: "/dashboard/orders/new" });
    expect(pageContextFor("/dashboard/manifests/settings")).toEqual({ path: "/dashboard/manifests/settings" });
    expect(pageContextFor("/dashboard/orders/abc/edit")).toEqual({ path: "/dashboard/orders/abc/edit" });
  });

  it("strips a trailing slash", () => {
    expect(pageContextFor("/dashboard/wallet/")).toEqual({ path: "/dashboard/wallet" });
    expect(pageContextFor("/dashboard/orders/o1/")).toEqual({
      path: "/dashboard/orders/o1",
      entityType: "order",
      entityId: "o1",
    });
  });

  it("falls back to /dashboard for anything outside the dashboard or not path-shaped", () => {
    expect(pageContextFor("/admin/tickets")).toEqual({ path: "/dashboard" });
    expect(pageContextFor("/")).toEqual({ path: "/dashboard" });
    expect(pageContextFor(null)).toEqual({ path: "/dashboard" });
    expect(pageContextFor("/dashboardx")).toEqual({ path: "/dashboard" });
    expect(pageContextFor("/dashboard/orders?x=1")).toEqual({ path: "/dashboard" });
    expect(pageContextFor("/dashboard/a b")).toEqual({ path: "/dashboard" });
    expect(pageContextFor(`/dashboard/${"a".repeat(300)}`)).toEqual({ path: "/dashboard" });
  });

  it("drops an id that is not id-shaped but keeps the path", () => {
    const longId = "a".repeat(101);
    expect(pageContextFor(`/dashboard/orders/${longId}`)).toEqual({ path: `/dashboard/orders/${longId}` });
    expect(pageContextFor("/dashboard/orders/[id]")).toEqual({ path: "/dashboard/orders/[id]" });
  });
});
