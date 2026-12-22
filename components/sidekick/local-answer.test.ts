import { describe, expect, it } from "vitest";
import { withLocalAnswer, type LocalAnswer } from "@/components/sidekick/local-answer";
import type { SidekickMessage } from "@/components/sidekick/message-list";

const preview = { title: "Create a support ticket", items: [], skipped: [], confirmLabel: "Create ticket" };
const local: LocalAnswer = {
  threadId: "t-1",
  answer: "I can create a ticket. Tap Confirm.",
  actions: [{ actionId: "a-1", kind: "create_ticket", preview, expiresAt: "2026-12-01T10:15:00.000Z" }],
  createdAt: "2026-12-01T10:00:00.000Z",
};

const question: SidekickMessage = { id: "u1", role: "user", content: { text: "Labels broken" }, createdAt: "2026-12-01T09:59:59.000Z" };

describe("withLocalAnswer", () => {
  it("appends the answer and its cards when the saved thread does not have them", () => {
    const out = withLocalAnswer([question], local, "t-1");
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "action"]);
    expect(out[1].content).toEqual({ text: local.answer });
    expect(out[2].content).toEqual({ actionId: "a-1", kind: "create_ticket", preview, status: "pending", result: null, expiresAt: "2026-12-01T10:15:00.000Z" });
  });

  it("does nothing once the saved thread has the answer after the latest question", () => {
    const saved: SidekickMessage[] = [question, { id: "s1", role: "assistant", content: { text: local.answer }, createdAt: local.createdAt }];
    expect(withLocalAnswer(saved, local, "t-1")).toBe(saved);
  });

  it("an identical older answer before the latest question does not count as saved", () => {
    const older: SidekickMessage[] = [
      { id: "u0", role: "user", content: { text: "Labels broken" }, createdAt: "2026-12-01T09:00:00.000Z" },
      { id: "s0", role: "assistant", content: { text: local.answer }, createdAt: "2026-12-01T09:00:01.000Z" },
      question,
    ];
    expect(withLocalAnswer(older, local, "t-1")).toHaveLength(5);
  });

  it("does nothing on another thread or without a local answer", () => {
    expect(withLocalAnswer([question], local, "t-2")).toEqual([question]);
    expect(withLocalAnswer([question], null, "t-1")).toEqual([question]);
  });
});
