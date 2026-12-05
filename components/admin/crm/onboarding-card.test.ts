import { describe, expect, it } from "vitest";
import { biggestDropIndex } from "@/components/admin/crm/onboarding-card";

describe("biggestDropIndex", () => {
  it("points at the step that loses the most merchants", () => {
    expect(biggestDropIndex([{ count: 94 }, { count: 80 }, { count: 30 }, { count: 25 }])).toBe(2);
  });
  it("ignores steps that grow and returns -1 when nothing drops", () => {
    expect(biggestDropIndex([{ count: 10 }, { count: 12 }, { count: 12 }])).toBe(-1);
    expect(biggestDropIndex([])).toBe(-1);
  });
});
