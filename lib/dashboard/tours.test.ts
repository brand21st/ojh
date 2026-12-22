import { describe, expect, it } from "vitest";
import { pendingTourFor, TOURS, type TourId } from "@/lib/dashboard/tours";

describe("TOURS", () => {
  it("targets only stable data-tour ids", () => {
    for (const [id, tour] of Object.entries(TOURS)) {
      expect(tour.path.startsWith("/dashboard"), id).toBe(true);
      for (const step of tour.steps) {
        if (step.element === undefined) continue;
        expect(String(step.element)).toMatch(/^\[data-tour='[a-z0-9-]+'\]$/);
      }
    }
  });

  it("never lets a tour click booking or save controls", () => {
    for (const tour of Object.values(TOURS)) {
      for (const step of tour.steps) {
        const selector = String(step.element ?? "");
        if (/save|book|orders-table|labels-table|submit/.test(selector)) {
          expect(step.disableActiveInteraction, selector).toBe(true);
        }
        expect(step.popover?.onNextClick).toBeUndefined();
      }
    }
  });
});

describe("pendingTourFor", () => {
  it("starts a pending tour only on its own page", () => {
    const id: TourId = "connect_india_post";
    expect(pendingTourFor(id, "/dashboard/integrations/india-post")).toBe(id);
    expect(pendingTourFor(id, "/dashboard/orders")).toBeNull();
    expect(pendingTourFor("nope", "/dashboard/orders")).toBeNull();
    expect(pendingTourFor(null, "/dashboard/orders")).toBeNull();
  });
});
