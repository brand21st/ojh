import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAgentLoop, type ChatFetch, type ChatMessage } from "@/modules/agent-core/loop";
import { defineTool } from "@/modules/agent-core/tools";

type Ctx = { calls: string[] };

const tools = {
  echo: defineTool<z.ZodObject<{ text: z.ZodString }>, Ctx>({
    description: "Echo text back.",
    schema: z.object({ text: z.string() }).strict(),
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
    run: async (ctx, args) => {
      ctx.calls.push(args.text);
      return { echoed: args.text };
    },
  }),
};

function toolCall(id: string, text = "hi") {
  return { id, type: "function" as const, function: { name: "echo", arguments: JSON.stringify({ text }) } };
}

function base(chat: ChatFetch, ctx: Ctx = { calls: [] }) {
  const messages: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "q" },
  ];
  return { messages, tools, ctx, model: "test/model", apiKey: "k", chat };
}

describe("runAgentLoop", () => {
  it("runs tools then answers", async () => {
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ choices: [{ message: { content: null, tool_calls: [toolCall("c1")] } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: "  Done.  " } }] });
    const ctx = { calls: [] as string[] };
    const result = await runAgentLoop(base(chat as unknown as ChatFetch, ctx));
    expect(result.answer).toBe("Done.");
    expect(result.toolLog).toHaveLength(1);
    expect(result.toolLog[0]).toMatchObject({ name: "echo", ok: true, result: JSON.stringify({ echoed: "hi" }) });
    expect(ctx.calls).toEqual(["hi"]);
    const secondBody = chat.mock.calls[1][0] as { messages: ChatMessage[]; tools: unknown[]; tool_choice: string; temperature: number };
    expect(secondBody.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect(secondBody.tools).toEqual([
      { type: "function", function: { name: "echo", description: "Echo text back.", parameters: tools.echo.parameters } },
    ]);
    expect(secondBody.tool_choice).toBe("auto");
    expect(secondBody.temperature).toBe(0.1);
  });

  it("forces tool_choice none on last round", async () => {
    let n = 0;
    const chat = vi.fn(async () => {
      n += 1;
      return { choices: [{ message: { content: "final", tool_calls: [toolCall(`c${n}`)] } }] };
    });
    const result = await runAgentLoop({ ...base(chat as unknown as ChatFetch), maxRounds: 4 });
    expect(chat).toHaveBeenCalledTimes(5);
    const bodies = chat.mock.calls.map((c) => (c as unknown as [{ tool_choice: string }])[0]);
    expect(bodies.at(-1)?.tool_choice).toBe("none");
    expect(bodies.slice(0, 4).every((b) => b.tool_choice === "auto")).toBe(true);
    expect(result.answer).toBe("final");
    expect(result.toolLog).toHaveLength(4);
  });

  it("caps calls per round at 6", async () => {
    const calls = Array.from({ length: 9 }, (_, i) => toolCall(`c${i}`, `t${i}`));
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ choices: [{ message: { content: null, tool_calls: calls } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: "ok" } }] });
    const ctx = { calls: [] as string[] };
    const result = await runAgentLoop(base(chat as unknown as ChatFetch, ctx));
    expect(result.toolLog).toHaveLength(6);
    expect(ctx.calls).toEqual(["t0", "t1", "t2", "t3", "t4", "t5"]);
  });

  it("keeps only the answered tool_calls on the assistant message", async () => {
    const calls = Array.from({ length: 9 }, (_, i) => toolCall(`c${i}`, `t${i}`));
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ choices: [{ message: { content: null, tool_calls: calls } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: "ok" } }] });
    const input = base(chat as unknown as ChatFetch);
    await runAgentLoop(input);
    const assistant = input.messages.find((m) => m.role === "assistant") as Extract<ChatMessage, { role: "assistant" }>;
    expect(assistant.tool_calls?.map((c) => c.id)).toEqual(["c0", "c1", "c2", "c3", "c4", "c5"]);
    const replied = input.messages.flatMap((m) => (m.role === "tool" ? [m.tool_call_id] : []));
    // Every tool_call on the assistant message has exactly one tool reply, as providers require.
    expect(replied).toEqual(assistant.tool_calls?.map((c) => c.id));
  });

  it("sums tokens", async () => {
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ choices: [{ message: { content: null, tool_calls: [toolCall("c1")] } }], usage: { prompt_tokens: 10, completion_tokens: 3 } })
      .mockResolvedValueOnce({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 20, completion_tokens: 5 } });
    const result = await runAgentLoop(base(chat as unknown as ChatFetch));
    expect(result.tokensIn).toBe(30);
    expect(result.tokensOut).toBe(8);
  });

  it("throws on empty answer", async () => {
    const chat = vi.fn().mockResolvedValueOnce({ choices: [{ message: { content: "   " } }] });
    await expect(runAgentLoop(base(chat as unknown as ChatFetch))).rejects.toThrow("empty answer");
  });
});
