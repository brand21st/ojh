import { hasConfirmedIndiaPostLoginAuthPhrase } from "@/modules/india-post/login-auth";

/**
 * - `refused`: India Post did not accept the saved login. The seller logs in again.
 * - `unreachable`: India Post did not answer. The saved login may be fine.
 */
export type IndiaPostLoginProblem = "refused" | "unreachable";

export function indiaPostLoginProblem(lastError: string | null | undefined): IndiaPostLoginProblem | null {
  const text = String(lastError ?? "").trim();
  if (!text) return null;
  return hasConfirmedIndiaPostLoginAuthPhrase(text) ? "refused" : "unreachable";
}
