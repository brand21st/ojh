/** Keep auth/session calls from hanging the login button or HTML proxy forever. */
export const SUPABASE_FETCH_TIMEOUT_MS = 12_000;

export function supabaseFetch(input: RequestInfo | URL, init?: RequestInit) {
  const timeout = AbortSignal.timeout(SUPABASE_FETCH_TIMEOUT_MS);
  const signal =
    typeof AbortSignal.any === "function" && init?.signal
      ? AbortSignal.any([init.signal, timeout])
      : timeout;
  return fetch(input, { ...init, signal });
}
