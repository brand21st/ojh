import { describe, expect, it, vi } from "vitest";
import { sendQuestion, type AskBody, type AskResponse } from "@/components/sidekick/ask-client";
import { ApiError } from "@/lib/hooks/use-api";

const body: AskBody = { question: "Where is it?", requestId: "r-1", page: { path: "/dashboard" } };
const done: AskResponse = { threadId: "t", answer: "Here.", actions: [], tools: [] };
const conflict = () => new ApiError("Still working", 409, [{ code: "CONFLICT" }]);

/** `replies` in order (the last one repeats); time moves only while sleeping. */
function setup(replies: unknown[]) {
  let time = 0;
  const post = vi.fn(async (sent: AskBody) => {
    void sent;
    const next = replies.length > 1 ? replies.shift() : replies[0];
    if (next instanceof Error) throw next;
    return next as AskResponse;
  });
  const sleep = vi.fn(async (ms: number) => void (time += ms));
  return { post, sleep, send: () => sendQuestion({ body, post, sleep, now: () => time }) };
}

describe("sendQuestion", () => {
  it.each([["a network error", new TypeError("Failed to fetch")], ...[502, 503, 504, 520, 522, 524].map((s) => [String(s), new ApiError("bad", s)] as const)])(
    "resends the same requestId 2 s after %s",
    async (_label, error) => {
      const t = setup([error, done]);
      expect(await t.send()).toBe(done);
      expect(t.post.mock.calls).toEqual([[body], [body]]);
      expect(t.sleep.mock.calls).toEqual([[2_000]]);
    }
  );

  it("checks every 5 s while the server answers CONFLICT", async () => {
    const t = setup([new TypeError("dropped"), conflict(), conflict(), done]);
    expect(await t.send()).toBe(done);
    expect(t.sleep.mock.calls).toEqual([[2_000], [5_000], [5_000]]);
  });

  it("stops checking after 90 s", async () => {
    const t = setup([conflict()]);
    await expect(t.send()).rejects.toMatchObject({ status: 409 });
    expect(t.post).toHaveBeenCalledTimes(19);
  });

  it.each([
    ["PROVIDER_ERROR", 422],
    ["RATE_LIMITED", 429],
    ["AUTH_REQUIRED", 401],
    ["VALIDATION_ERROR", 422],
    ["JOB_FAILED", 500],
    ["CONFLICT_OTHER", 409],
  ])("does not resend after %s", async (code, status) => {
    const t = setup([new ApiError("no", status, [{ code }]), done]);
    await expect(t.send()).rejects.toMatchObject({ status });
    expect(t.post).toHaveBeenCalledTimes(1);
  });

  it("gives up after three connection failures in a row", async () => {
    const t = setup([new TypeError("offline")]);
    await expect(t.send()).rejects.toThrow("Could not reach PostBus. Check your connection and try again.");
    expect(t.post).toHaveBeenCalledTimes(3);
  });
});
