import { describe, expect, it, vi } from "vitest";
import { OpenRouterError, type ChatFetch } from "@/modules/agent-core/loop";
import { resilientChat } from "@/modules/agent-core/resilient-chat";

const ok = { choices: [{ message: { content: "fine" } }] };
const http = (status: number) => new OpenRouterError(`OpenRouter ${status}`, "http", status);
const timeout = () => new OpenRouterError("OpenRouter timeout", "timeout");

/** `replies` are used in order; an Error is thrown, anything else is returned. */
function setup(replies: unknown[], deadlineAt = 75_000) {
  const chat = vi.fn(async (body: Record<string, unknown>, apiKey: string, options?: { timeoutMs?: number }) => {
    void body;
    void apiKey;
    void options;
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next as never;
  });
  const onFailure = vi.fn();
  const sleep = vi.fn(async () => {});
  const send = resilientChat({ chat: chat as unknown as ChatFetch, models: ["a", "b"], deadlineAt, now: () => 0, sleep, onFailure });
  return { chat, send, sleep, onFailure, models: () => chat.mock.calls.map(([body]) => body.model) };
}

describe("resilientChat", () => {
  it("tries the main model twice, then the backup, on 503", async () => {
    const t = setup([http(503), http(503), ok]);
    expect(await t.send({ model: "ignored", temperature: 0.1 }, "k")).toEqual({ ...ok, model: "b" });
    expect(t.models()).toEqual(["a", "a", "b"]);
    expect(t.chat.mock.calls[2][0]).toMatchObject({ temperature: 0.1 });
    expect(t.sleep).toHaveBeenCalledWith(400);
    expect(t.onFailure).toHaveBeenNthCalledWith(1, { model: "a", attempt: 1, kind: "http", status: 503 });
    expect(t.onFailure).toHaveBeenCalledTimes(2);
  });

  it("does not call the backup when the second try works", async () => {
    const t = setup([http(429), ok]);
    await t.send({}, "k");
    expect(t.models()).toEqual(["a", "a"]);
  });

  it("goes straight to the backup after a timeout", async () => {
    const t = setup([timeout(), ok]);
    await t.send({}, "k");
    expect(t.models()).toEqual(["a", "b"]);
  });

  it.each([400, 404])("goes straight to the backup on %i", async (status) => {
    const t = setup([http(status), ok]);
    await t.send({}, "k");
    expect(t.models()).toEqual(["a", "b"]);
  });

  it.each([401, 402, 403])("stops at once on %i", async (status) => {
    const t = setup([http(status), ok]);
    await expect(t.send({}, "k")).rejects.toMatchObject({ status });
    expect(t.models()).toEqual(["a"]);
  });

  it("treats a completion without choices as bad_response", async () => {
    const t = setup([{}, { choices: [] }, ok]);
    await t.send({}, "k");
    expect(t.models()).toEqual(["a", "a", "b"]);
    expect(t.onFailure).toHaveBeenNthCalledWith(1, { model: "a", attempt: 1, kind: "bad_response", status: null });
  });

  it("treats an unknown error as a network fault and rejects with the last one", async () => {
    const t = setup([new Error("socket"), http(503), http(500), http(502)]);
    await expect(t.send({}, "k")).rejects.toMatchObject({ status: 502 });
    expect(t.models()).toEqual(["a", "a", "b", "b"]);
  });

  it("stays on the backup for later calls once it was needed", async () => {
    const t = setup([timeout(), ok, ok]);
    await t.send({}, "k");
    await t.send({}, "k");
    expect(t.models()).toEqual(["a", "b", "b"]);
  });

  it("caps timeoutMs to the time left before deadlineAt", async () => {
    const short = setup([ok], 10_000);
    await short.send({}, "k");
    expect(short.chat.mock.calls[0][2]).toEqual({ timeoutMs: 10_000 });
    const long = setup([ok]);
    await long.send({}, "k");
    expect(long.chat.mock.calls[0][2]).toEqual({ timeoutMs: 25_000 });
  });

  it("throws without calling when under 1_000 ms are left", async () => {
    const t = setup([ok], 999);
    await expect(t.send({}, "k")).rejects.toMatchObject({ kind: "timeout" });
    expect(t.chat).not.toHaveBeenCalled();
  });
});
