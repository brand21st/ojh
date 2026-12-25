import { expect, it } from "vitest";
import { dateArg, indiaRange, indiaTime, indiaToday } from "@/modules/ai-connect/dates";

it("uses the Indian day just after midnight", () => {
  expect(indiaToday(new Date("2026-12-24T19:00:00Z"))).toBe("2026-12-25");
  expect(indiaRange("2026-12-25", "2026-12-25")).toEqual({ from: "2026-12-24T18:30:00.000Z", to: "2026-12-25T18:29:59.999Z" });
});

it("accepts only real dates", () => {
  expect(dateArg.safeParse("2026-02-28").success).toBe(true);
  for (const value of ["2026-02-30", "2026-13-01", "25-12-2026", "today", ""]) expect(dateArg.safeParse(value).success).toBe(false);
});

it("writes stored times in Indian time", () => {
  expect(indiaTime("2026-12-24T19:00:00+00:00")).toBe("2026-12-25T00:30:00+05:30");
  expect(indiaTime(null)).toBeNull();
  expect(indiaTime("nonsense")).toBeNull();
});
