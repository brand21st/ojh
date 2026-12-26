import { describe, expect, it } from "vitest";
import { INDIAN_STATES } from "@/lib/indian-states";
import { indianStateKey } from "./state-match";

describe("indianStateKey", () => {
  it("recognises every state on our own list", () => {
    const names = (INDIAN_STATES as readonly unknown[]).map((row) =>
      typeof row === "string" ? row : String((row as { name?: string; label?: string }).name ?? (row as { label?: string }).label)
    );
    expect(names.filter((name) => !indianStateKey(name))).toEqual([]);
  });

  it.each([
    ["KL", "Kerala"],
    ["Orissa", "ODISHA"],
    ["Pondicherry", "Puducherry"],
    ["Jammu & Kashmir", "Ladakh"],
    ["Telangana", "Andhra Pradesh"],
  ])("treats %s and %s as the same", (left, right) => {
    expect(indianStateKey(left)).toBe(indianStateKey(right));
    expect(indianStateKey(left)).not.toBeNull();
  });

  it("does not guess at text that is not a state", () => {
    expect(indianStateKey("Kozhikode")).toBeNull();
    expect(indianStateKey("")).toBeNull();
  });
});
