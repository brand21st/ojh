import { beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.fn();
vi.mock("@/modules/onboarding/analytics", () => ({
  captureOnboardingAnalytics: (...args: unknown[]) => capture(...args),
}));

import { isOnboardingEvent, recordOnboardingEvent, sanitizeEventProps } from "@/modules/onboarding/events";

const ORG = "11111111-1111-4111-8111-111111111111";

function fakeAdmin(insertedSequence: boolean[]) {
  const calls: unknown[] = [];
  let i = 0;
  const admin = {
    from: vi.fn(() => ({
      upsert: vi.fn((row: unknown) => {
        calls.push(row);
        const inserted = insertedSequence[i++] ?? false;
        return { select: () => Promise.resolve({ data: inserted ? [{ id: "e" }] : [], error: null }) };
      }),
    })),
  };
  return { admin, calls };
}

beforeEach(() => capture.mockReset());

describe("sanitizeEventProps", () => {
  it("keeps only allowlisted keys with short scalar values", () => {
    const out = sanitizeEventProps({
      step_key: "awb_series",
      status: "completed",
      email: "a@b.com",
      phone: "+919999999999",
      name: "Asha",
      address: "12 MG Road",
      progress: 40,
      source: "x".repeat(65),
      language: { nested: true },
    });
    expect(out).toEqual({ step_key: "awb_series", status: "completed", progress: 40 });
  });

  it("drops values that look like an email or phone even in allowed keys", () => {
    expect(sanitizeEventProps({ source: "a@b.com", tour_id: "+91 98765 43210" })).toEqual({});
  });
});

describe("recordOnboardingEvent", () => {
  it("captures to PostHog only when the row is new", async () => {
    const { admin, calls } = fakeAdmin([true, false]);
    const first = await recordOnboardingEvent(admin as never, ORG, "onboarding_step_completed", "k1", { step_key: "awb_series" });
    const second = await recordOnboardingEvent(admin as never, ORG, "onboarding_step_completed", "k1", { step_key: "awb_series" });
    expect(first).toEqual({ recorded: true });
    expect(second).toEqual({ recorded: false });
    expect(calls).toHaveLength(2);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][0]).toMatchObject({
      distinctId: `org:${ORG}`,
      event: "onboarding_step_completed",
      properties: { step_key: "awb_series", organization_id: ORG },
    });
  });

  it("rejects unknown events without touching the database", async () => {
    const { admin, calls } = fakeAdmin([true]);
    await expect(recordOnboardingEvent(admin as never, ORG, "drop_tables" as never, "k", {})).resolves.toEqual({ recorded: false });
    expect(calls).toHaveLength(0);
    expect(isOnboardingEvent("onboarding_tour_started")).toBe(true);
  });
});
