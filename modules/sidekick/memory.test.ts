import { describe, expect, it } from "vitest";
import { lookupMessage, savedToolCalls } from "@/modules/sidekick/memory";

const entry = (name: string, result: string | undefined, ok = true) => ({ name, arguments: "{}", ok, result });

describe("savedToolCalls", () => {
  it("keeps results only from get_*, find_orders and list_orders, cut to 3_000 characters", () => {
    const saved = savedToolCalls([
      entry("get_order", "x".repeat(4_000)),
      entry("find_orders", "found"),
      entry("list_orders", "listed"),
      entry("read_help_page", "long help"),
      entry("create_support_ticket", "card"),
      { name: "get_wallet", arguments: "{}", ok: false, error: "nope" },
    ]);
    expect(saved.map((call) => call.result?.length)).toEqual([3_000, 5, 6, undefined, undefined, undefined]);
    expect(saved[5]).toEqual({ name: "get_wallet", arguments: "{}", ok: false, error: "nope" });
  });
});

describe("lookupMessage", () => {
  it("starts the replay with its time and lists each result", () => {
    const message = lookupMessage("2026-12-25T05:00:00.000Z", savedToolCalls([entry("get_order", '{"status":"BOOKED"}'), entry("read_help_page", "help")]));
    expect(message).toEqual({
      role: "user",
      content: '[Data looked up at 2026-12-25 10:30 IST. It may have changed.]\nget_order {}: {"status":"BOOKED"}',
    });
  });

  it.each([null, "junk", [], [{ name: "get_order", ok: true }]])("is null when nothing was kept (%j)", (calls) => {
    expect(lookupMessage("2026-12-25T05:00:00.000Z", calls)).toBeNull();
  });
});
