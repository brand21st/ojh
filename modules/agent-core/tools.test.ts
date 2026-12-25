import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineTool, runTool, toolSpecs } from "@/modules/agent-core/tools";

const logError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ logError }));

type Ctx = { org: string };

const tools = {
  echo: defineTool<z.ZodObject<{ text: z.ZodString }>, Ctx>({
    description: "Echo.",
    schema: z.object({ text: z.string().min(2, "text is too short") }),
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    run: async (ctx, args) => ({ org: ctx.org, text: args.text }),
  }),
  big: defineTool<z.ZodObject<Record<string, never>>, Ctx>({
    description: "Big.",
    schema: z.object({}),
    parameters: { type: "object", properties: {} },
    run: async () => ({ blob: "x".repeat(20_000) }),
  }),
  boom: defineTool<z.ZodObject<Record<string, never>>, Ctx>({
    description: "Throws.",
    schema: z.object({}),
    parameters: { type: "object", properties: {} },
    run: async () => {
      throw new Error("secret database detail");
    },
  }),
};

const ctx: Ctx = { org: "org-1" };

describe("runTool", () => {
  it("runs a tool with validated arguments and the caller's context", async () => {
    expect(await runTool(tools, ctx, "echo", JSON.stringify({ text: "hi" }))).toEqual({
      ok: true,
      result: JSON.stringify({ org: "org-1", text: "hi" }),
    });
  });

  it("treats empty arguments as {}", async () => {
    expect(await runTool(tools, ctx, "boom", "")).toEqual({ ok: false, error: "The data for this question could not be loaded." });
  });

  it("rejects an unknown tool, including Object.prototype names", async () => {
    expect(await runTool(tools, ctx, "nope", "{}")).toEqual({ ok: false, error: "Unknown tool nope" });
    expect(await runTool(tools, ctx, "toString", "{}")).toEqual({ ok: false, error: "Unknown tool toString" });
  });

  it("rejects arguments that are not JSON", async () => {
    expect(await runTool(tools, ctx, "echo", "{text:")).toEqual({ ok: false, error: "Arguments were not valid JSON." });
  });

  it("joins schema issue messages", async () => {
    expect(await runTool(tools, ctx, "echo", JSON.stringify({ text: "h" }))).toEqual({ ok: false, error: "text is too short" });
  });

  it("truncates results over 12,000 characters", async () => {
    const out = await runTool(tools, ctx, "big", "{}");
    expect(out.ok).toBe(true);
    expect(out.result).toHaveLength(12_000 + "…(truncated)".length);
    expect(out.result?.endsWith("…(truncated)")).toBe(true);
    expect(out.result?.startsWith('{"blob":"xxx')).toBe(true);
  });

  it("hides a thrown error behind a generic message", async () => {
    const out = await runTool(tools, ctx, "boom", "{}");
    expect(out).toEqual({ ok: false, error: "The data for this question could not be loaded." });
    expect(JSON.stringify(out)).not.toContain("secret");
  });

  it("logs agent.tool_failed with the tool name and cause, and hides the cause from the model", async () => {
    logError.mockClear();
    const out = await runTool(tools, ctx, "boom", "{}");
    expect(logError).toHaveBeenCalledWith("agent.tool_failed", { tool: "boom", message: "secret database detail" });
    expect(JSON.stringify(out)).not.toContain("secret");
  });
});

describe("toolSpecs", () => {
  it("lists every tool as an OpenRouter function", () => {
    expect(toolSpecs(tools).map((s) => s.function.name)).toEqual(["echo", "big", "boom"]);
    expect(toolSpecs(tools)[0]).toEqual({ type: "function", function: { name: "echo", description: "Echo.", parameters: tools.echo.parameters } });
  });
});
