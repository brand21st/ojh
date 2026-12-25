import { z } from "zod";
import { logError } from "@/lib/logger";

/** A tool the agent loop may call. `run` receives the caller's context and validated arguments. */
export type AgentToolDef<S extends z.ZodTypeAny, C> = {
  description: string;
  schema: S;
  parameters: Record<string, unknown>;
  run: (ctx: C, args: z.infer<S>) => Promise<unknown>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AgentTools<C> = Record<string, AgentToolDef<any, C>>;

export function defineTool<S extends z.ZodTypeAny, C>(def: AgentToolDef<S, C>) {
  return def;
}

/** OpenRouter `tools` array for a tool set. */
export function toolSpecs<C>(tools: AgentTools<C>) {
  return Object.entries(tools).map(([name, def]) => ({
    type: "function" as const,
    function: { name, description: def.description, parameters: def.parameters },
  }));
}

const MAX_TOOL_RESULT_CHARS = 12_000;

/** Validates arguments and runs a tool; errors become a JSON result the model can explain. */
export async function runTool<C>(
  tools: AgentTools<C>,
  ctx: C,
  name: string,
  rawArgs: string
): Promise<{ ok: boolean; result?: string; error?: string }> {
  const def = Object.prototype.hasOwnProperty.call(tools, name) ? tools[name] : undefined;
  if (!def) return { ok: false, error: `Unknown tool ${name}` };
  let parsedArgs: unknown;
  try {
    parsedArgs = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return { ok: false, error: "Arguments were not valid JSON." };
  }
  const args = def.schema.safeParse(parsedArgs);
  if (!args.success) return { ok: false, error: args.error.issues.map((i: z.ZodIssue) => i.message).join("; ") };
  try {
    const result = await def.run(ctx, args.data);
    let text = JSON.stringify(result);
    if (text.length > MAX_TOOL_RESULT_CHARS) text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)}…(truncated)`;
    return { ok: true, result: text };
  } catch (error) {
    logError("agent.tool_failed", { tool: name, message: error instanceof Error ? error.message : "unknown" });
    return { ok: false, error: "The data for this question could not be loaded." };
  }
}
