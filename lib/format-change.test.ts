import { describe, expect, it } from "vitest";
import { formatPercentChange } from "@/lib/format";

describe("formatPercentChange", () => {
  it.each([
    [51.17773019271949, "+51.2%"],
    [1250, "+1,250%"],
    [-33.333333333333336, "-33.3%"],
    [0, "0%"],
    [-0.04, "0%"],
  ])("shows %s as %s", (change, text) => {
    expect(formatPercentChange(change)).toBe(text);
  });
});
