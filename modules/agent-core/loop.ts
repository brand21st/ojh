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

export type ChatFetch = (
  body: Record<string, unknown>,
  apiKey: string,
  options?: { timeoutMs?: number }
) => Promise<Completion>;

/** Why an AI call failed. `status` is set for kind "http" only. */
export class OpenRouterError extends Error {
  constructor(
    message: string,
    readonly kind: "http" | "timeout" | "network" | "bad_response",
    readonly status: number | null = null
  ) {
    super(message);
    this.name = "OpenRouterError";
  }
}

const DEFAULT_CALL_TIMEOUT_MS = 30_000;
/** With less than this left before the deadline, the model must answer now instead of using tools. */
const FINAL_ANSWER_RESERVE_MS = 20_000;

function fetchFailure(error: unknown) {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "unknown";
  return new OpenRouterError(`OpenRouter ${message}`, name === "TimeoutError" || name === "AbortError" ? "timeout" : "network");
}

export type ToolLogEntry = { name: string; arguments: string; ok: boolean; result?: string; error?: string };

/** OpenRouter chat completions client; `title` is sent as the X-Title header. */
export function openRouterFetch(title: string): ChatFetch {
  return async (body, apiKey, options) => {
    // One signal covers the headers and the body, so a stalled body also times out.
    const signal = AbortSignal.timeout(options?.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS);
    const response = await fetch(`${OPENROUTER_API_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://postbus.in",
        "X-Title": title,
      },
      body: JSON.stringify(body),
      signal,
    }).catch((error: unknown) => {
      throw fetchFailure(error);
    });
    if (!response.ok) throw new OpenRouterError(`OpenRouter ${response.status}`, "http", response.status);
    const text = await response.text().catch((error: unknown) => {
      throw fetchFailure(error);
    });
    let completion: (Completion & { error?: unknown }) | null = null;
    try {
      completion = JSON.parse(text);
    } catch {
      // not JSON: reported as a bad response below
    }
    if (!completion || completion.error || !completion.choices?.length) {
      throw new OpenRouterError("OpenRouter returned no answer", "bad_response");
    }
    return completion;
  };
}

/**
 * Tool-calling loop: up to `maxRounds` tool rounds, then one final round with tool_choice "none".
 * Appends to `messages` in place. Throws Error("empty answer") when the final message has no text.
 * `deadlineAt`: close to it, tools stop and the model must answer. `retryEmpty`: ask once more
 * when the final message has no text. `model` in the result is the one that gave the last message.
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
  deadlineAt?: number;
  retryEmpty?: boolean;
}): Promise<{ answer: string; toolLog: ToolLogEntry[]; tokensIn: number; tokensOut: number; model: string }> {
  const { messages, tools, ctx, model, apiKey, chat } = input;
  const maxRounds = input.maxRounds ?? 4;
  const maxCallsPerRound = input.maxCallsPerRound ?? 6;
  const temperature = input.temperature ?? 0.1;
  const specs = toolSpecs(tools);
  const toolLog: ToolLogEntry[] = [];
  let answer = "";
  let tokensIn = 0;
  let tokensOut = 0;
  let answeredBy = model;
  const send = async (toolChoice: "none" | "auto") => {
    const completion = await chat({ model, temperature, messages, tools: specs, tool_choice: toolChoice }, apiKey);
    tokensIn += completion.usage?.prompt_tokens ?? 0;
    tokensOut += completion.usage?.completion_tokens ?? 0;
    answeredBy = completion.model || model;
    return completion.choices?.[0]?.message;
  };
  for (let round = 0; round <= maxRounds; round += 1) {
    const outOfTime = input.deadlineAt !== undefined && input.deadlineAt - Date.now() < FINAL_ANSWER_RESERVE_MS;
    const lastRound = round === maxRounds || outOfTime;
    const message = await send(lastRound ? "none" : "auto");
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
  if (!answer && input.retryEmpty) answer = (await send("none"))?.content?.trim() ?? "";
  if (!answer) throw new Error("empty answer");
  return { answer, toolLog, tokensIn, tokensOut, model: answeredBy };
}
