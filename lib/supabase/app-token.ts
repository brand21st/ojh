import { headers } from "next/headers";
import { z } from "zod";

/** Sent by the PostBus mobile app, so other callers' bearer tokens (cron, API keys) are left alone. */
export const MOBILE_APP_HEADER = "x-postbus-app";

export function isMobileAppRequest(source: Headers) {
  return source.get(MOBILE_APP_HEADER) === "1";
}

export function appTokenFromHeaders(source: Headers) {
  if (!isMobileAppRequest(source)) return null;
  const match = /^Bearer\s+([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(source.get("authorization")?.trim() ?? "");
  return match?.[1] ?? null;
}

/**
 * Which sign-in the app's token belongs to. The token is not checked here: call only after the
 * request's user has been verified.
 */
export function sessionIdFromHeaders(source: Headers) {
  const payload = appTokenFromHeaders(source)?.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { session_id?: unknown };
    return z.uuid().safeParse(claims?.session_id).data ?? null;
  } catch {
    return null;
  }
}

/** The app keeps its own Supabase session and sends the access token; browsers keep using cookies. */
export async function readAppAccessToken() {
  try {
    return appTokenFromHeaders(await headers());
  } catch {
    // No request (build time, workers).
    return null;
  }
}
