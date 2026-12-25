import { OpenRouterError, type ChatFetch } from "@/modules/agent-core/loop";

export type ChatFailure = { model: string; attempt: number; kind: OpenRouterError["kind"]; status: number | null };

const CALL_TIMEOUT_MS = 25_000;
const MIN_CALL_MS = 1_000;
const RETRY_DELAY_MS = 400;
const TRIES_PER_MODEL = 2;

function asOpenRouterError(error: unknown) {
  if (error instanceof OpenRouterError) return error;
  return new OpenRouterError(error instanceof Error ? error.message : "unknown", "network");
}

/** What to do after a failure: try the same model again, move to the backup, or give up. */
function nextStep(error: OpenRouterError): "retry" | "backup" | "stop" {
  if (error.kind === "timeout") return "backup";
  if (error.kind !== "http") return "retry";
  const status = error.status ?? 0;
  // The key or its credits are the problem, so no model would answer.
  if (status === 401 || status === 402 || status === 403) return "stop";
  return status === 408 || status === 429 || status >= 500 ? "retry" : "backup";
}

/**
 * A ChatFetch that survives brief AI faults: each model is tried up to twice, in order, and no
 * call outlives `deadlineAt`. `models` replaces body.model. Once a backup was needed, later calls
 * of the same answer start with it.
 */
export function resilientChat(input: {
  chat: ChatFetch;
  models: [string, ...string[]];
  deadlineAt: number;
  callTimeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onFailure?: (failure: ChatFailure) => void;
}): ChatFetch {
  const { chat, models, deadlineAt, onFailure } = input;
  const callTimeoutMs = input.callTimeoutMs ?? CALL_TIMEOUT_MS;
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let start = 0;

  return async (body, apiKey) => {
    let last: OpenRouterError | null = null;
    for (; start < models.length; start += 1) {
      const model = models[start];
      for (let attempt = 1; attempt <= TRIES_PER_MODEL; attempt += 1) {
        const left = deadlineAt - now();
        if (left < MIN_CALL_MS) throw last ?? new OpenRouterError("answer time limit reached", "timeout");
        try {
          const completion = await chat({ ...body, model }, apiKey, { timeoutMs: Math.min(callTimeoutMs, left) });
          if (!completion?.choices?.length) throw new OpenRouterError("OpenRouter returned no choices", "bad_response");
          // Named here when the provider does not say, so the caller always knows who answered.
          return completion.model ? completion : { ...completion, model };
        } catch (error) {
          last = asOpenRouterError(error);
          onFailure?.({ model, attempt, kind: last.kind, status: last.status });
          const step = nextStep(last);
          if (step === "stop") throw last;
          if (step === "backup" || attempt === TRIES_PER_MODEL) break;
          await sleep(RETRY_DELAY_MS);
        }
      }
    }
    // Every model failed; a later call starts over with the last one.
    start = models.length - 1;
    throw last ?? new OpenRouterError("no model answered", "network");
  };
}
