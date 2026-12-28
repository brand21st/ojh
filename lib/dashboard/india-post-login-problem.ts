import { hasConfirmedIndiaPostLoginAuthPhrase } from "@/modules/india-post/login-auth";

/**
 * - `refused`: India Post did not accept the saved login. The seller logs in again.
 * - `blocked`: India Post has switched this account's login off. A new password does not help.
 * - `unreachable`: India Post did not answer. The saved login may be fine.
 */
export type IndiaPostLoginProblem = "refused" | "blocked" | "unreachable";

const BLOCKED_PATTERNS = [/\brealm not enabled\b/i, /\baccount (?:is )?(?:disabled|locked)\b/i];

export function indiaPostLoginProblem(lastError: string | null | undefined): IndiaPostLoginProblem | null {
  const text = String(lastError ?? "").trim();
  if (!text) return null;
  if (BLOCKED_PATTERNS.some((pattern) => pattern.test(text))) return "blocked";
  return hasConfirmedIndiaPostLoginAuthPhrase(text) ? "refused" : "unreachable";
}
