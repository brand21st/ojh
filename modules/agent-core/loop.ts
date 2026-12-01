import { runTool, toolSpecs, type AgentTools } from "@/modules/agent-core/tools";
import { OPENROUTER_API_BASE } from "@/modules/openrouter/platform-config";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type Completion = {
  choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
};

export type ChatFetch = (body: Record<string, unknown>, apiKey: string) => Promise<Completion>;

export type ToolLogEntry = { name: string; arguments: string; ok: boolean; result?: string; error?: string };

/** OpenRouter chat completions client; `title` is sent as the X-Title header. */
export function openRouterFetch(title: string): ChatFetch {
  return async (body, apiKey) => {
    const response = await fetch(`${OPENROUTER_API_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://postbus.in",
        "X-Title": title,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`OpenRouter ${response.status}`);
    return (await response.json()) as Completion;
  };
}

/**
 * Tool-calling loop: up to `maxRounds` tool rounds, then one final round with tool_choice "none".
 * Appends to `messages` in place. Throws Error("empty answer") when the final message has no text.
 */
export async function runAgentLoop<C>(input: {
  messages: ChatMessage[];
  tools: AgentTools<C>;
  ctx: C;
  model: string;
  apiKey: string;
  chat: ChatFetch;
  maxRounds?: number;
  maxCallsPerRound?: number;
  temperature?: number;
}): Promise<{ answer: string; toolLog: ToolLogEntry[]; tokensIn: number; tokensOut: number }> {
  const { messages, tools, ctx, model, apiKey, chat } = input;
  const maxRounds = input.maxRounds ?? 4;
  const maxCallsPerRound = input.maxCallsPerRound ?? 6;
  const temperature = input.temperature ?? 0.1;
  const specs = toolSpecs(tools);
  const toolLog: ToolLogEntry[] = [];
  let answer = "";
  let tokensIn = 0;
  let tokensOut = 0;
  for (let round = 0; round <= maxRounds; round += 1) {
    const lastRound = round === maxRounds;
    const completion = await chat(
      { model, temperature, messages, tools: specs, tool_choice: lastRound ? "none" : "auto" },
      apiKey
    );
    tokensIn += completion.usage?.prompt_tokens ?? 0;
    tokensOut += completion.usage?.completion_tokens ?? 0;
    const message = completion.choices?.[0]?.message;
    const calls = message?.tool_calls ?? [];
    if (!calls.length || lastRound) {
      answer = message?.content?.trim() ?? "";
      break;
    }
    // Providers require a tool reply for every tool_call on the assistant message, so the
    // message keeps only the calls that are actually run this round.
    const kept = calls.slice(0, maxCallsPerRound);
    messages.push({ role: "assistant", content: message?.content ?? null, tool_calls: kept });
    for (const call of kept) {
      const result = await runTool(tools, ctx, call.function.name, call.function.arguments);
      toolLog.push({ name: call.function.name, arguments: call.function.arguments, ...result });
      messages.push({ role: "tool", tool_call_id: call.id, content: result.ok ? result.result! : JSON.stringify({ error: result.error }) });
    }
  }
  if (!answer) throw new Error("empty answer");
  return { answer, toolLog, tokensIn, tokensOut };
}
