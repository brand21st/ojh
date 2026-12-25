import type { AskedAction } from "@/components/sidekick/local-answer";
import type { PageContext } from "@/components/sidekick/use-page-context";
import { ApiError } from "@/lib/hooks/use-api";

export type AskBody = { question: string; requestId: string; threadId?: string; page: PageContext };
export type AskResponse = { threadId: string; answer: string; actions: AskedAction[]; tools: unknown[] };

const RESEND_DELAY_MS = 2_000;
const MAX_CONNECTION_FAILURES = 3;
/** Slow enough to stay under the server's limit of 20 questions a minute. */
const STILL_WORKING_DELAY_MS = 5_000;
/** A little longer than the server's own answer time limit. */
const STILL_WORKING_MAX_MS = 90_000;
const PROXY_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524]);

/** The answer may exist on the server although it did not arrive here. */
function connectionLost(error: unknown) {
  // An ApiError with a success status means the body was empty or cut off.
  return error instanceof ApiError ? error.status < 400 || PROXY_STATUSES.has(error.status) : true;
}

function stillWorking(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === "CONFLICT";
}

/**
 * Sends one question and recovers from a dropped connection. Every send carries the same
 * requestId, so the server returns the saved answer instead of asking the AI twice.
 */
export async function sendQuestion(input: {
  body: AskBody;
  post: (body: AskBody) => Promise<AskResponse>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<AskResponse> {
  const { body, post } = input;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = input.now ?? Date.now;
  const startedAt = now();
  let failures = 0;
  for (;;) {
    try {
      return await post(body);
    } catch (error) {
      if (stillWorking(error)) {
        if (now() - startedAt >= STILL_WORKING_MAX_MS) throw error;
        failures = 0;
        await sleep(STILL_WORKING_DELAY_MS);
        continue;
      }
      if (!connectionLost(error)) throw error;
      failures += 1;
      if (failures >= MAX_CONNECTION_FAILURES) {
        throw new Error("Could not reach PostBus. Check your connection and try again.", { cause: error });
      }
      await sleep(RESEND_DELAY_MS);
    }
  }
}
