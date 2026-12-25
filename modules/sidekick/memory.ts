import { indianTime } from "@/modules/sidekick/indian-time";
import type { ChatMessage, ToolLogEntry } from "@/modules/agent-core/loop";

/**
 * What Sidekick remembers of the data behind an answer. Results of lookups about the merchant's
 * workspace are saved with the answer (sidekick_messages.tool_calls) and given back with later
 * questions. Help pages are not kept: they are always available.
 */

const RESULT_MAX_CHARS = 3_000;

export type SavedToolCall = { name: string; arguments: string; ok: boolean; result?: string; error?: string };

const isLookup = (name: string) => name.startsWith("get_") || name === "find_orders" || name === "list_orders";

export function savedToolCalls(log: ToolLogEntry[]): SavedToolCall[] {
  return log.map(({ name, arguments: args, ok, result, error }) => ({
    name,
    arguments: args,
    ok,
    ...(ok && result && isLookup(name) ? { result: result.slice(0, RESULT_MAX_CHARS) } : {}),
    ...(error === undefined ? {} : { error }),
  }));
}

/** The saved lookups of one answer as a message for the model, or null when it had none. */
export function lookupMessage(createdAt: string, toolCalls: unknown): ChatMessage | null {
  if (!Array.isArray(toolCalls)) return null;
  const lines = (toolCalls as Array<Partial<SavedToolCall> | null>).flatMap((call) =>
    call?.name && typeof call.result === "string" ? [`${call.name} ${call.arguments ?? "{}"}: ${call.result}`] : []
  );
  if (!lines.length) return null;
  return { role: "user", content: [`[Data looked up at ${indianTime(createdAt)}. It may have changed.]`, ...lines].join("\n") };
}
