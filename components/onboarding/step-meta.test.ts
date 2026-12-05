import { describe, expect, it } from "vitest";
import { STEP_META, STATUS_LABELS } from "@/components/onboarding/step-meta";
import { STEP_KEYS, STEP_STATUSES } from "@/modules/onboarding/steps";

describe("STEP_META", () => {
  it("describes every step with an in-app link", () => {
    for (const key of STEP_KEYS) {
      const meta = STEP_META[key];
      expect(meta, key).toBeDefined();
      expect(meta.title.length).toBeGreaterThan(3);
      expect(meta.href.startsWith("/dashboard")).toBe(true);
    }
  });

  it("labels every status", () => {
    for (const status of STEP_STATUSES) expect(STATUS_LABELS[status]).toBeTruthy();
    expect(STATUS_LABELS.needs_assistance).toBe("Needs Assistance");
  });
});
