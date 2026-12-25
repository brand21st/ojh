import { createSign } from "node:crypto";
import type { AlertMessage } from "@/modules/mobile/message";

/**
 * Firebase Cloud Messaging over plain HTTP. FIREBASE_SERVICE_ACCOUNT holds the service account JSON,
 * as is or base64. Without it push is off and everything else keeps working.
 */
type ServiceAccount = { project_id: string; client_email: string; private_key: string };

export type SendResult = "sent" | "gone" | "retry";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const TIMEOUT_MS = 10_000;

let cached: { key: string; token: string; expiresAt: number } | null = null;

export function readServiceAccount(raw = process.env.FIREBASE_SERVICE_ACCOUNT): ServiceAccount | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const json = JSON.parse(value.startsWith("{") ? value : Buffer.from(value, "base64").toString("utf8"));
    if (!json.project_id || !json.client_email || !json.private_key) return null;
    return {
      project_id: String(json.project_id),
      client_email: String(json.client_email),
      private_key: String(json.private_key).replace(/\\n/g, "\n"),
    };
  } catch {
    return null;
  }
}

async function accessToken(account: ServiceAccount, fetchImpl: typeof fetch, now: number) {
  if (cached && cached.key === account.client_email && cached.expiresAt > now + 60_000) return cached.token;
  const seconds = Math.floor(now / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: TOKEN_URL,
    iat: seconds,
    exp: seconds + 3600,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url");
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!response.ok || !body?.access_token) throw new Error(`Firebase sign-in failed (${response.status}).`);
  cached = {
    key: account.client_email,
    token: body.access_token,
    expiresAt: now + Number(body.expires_in ?? 3600) * 1000,
  };
  return body.access_token;
}

export function createFcmSender(account: ServiceAccount, fetchImpl: typeof fetch = fetch) {
  return async (message: AlertMessage): Promise<SendResult> => {
    const token = await accessToken(account, fetchImpl, Date.now());
    const response = await fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }
    );
    if (response.ok) return "sent";
    const text = await response.text().catch(() => "");
    // Uninstalled, or a token from another Firebase project.
    if (response.status === 404 || /UNREGISTERED|SENDER_ID_MISMATCH/.test(text)) return "gone";
    return "retry";
  };
}

export function resetFcmTokenForTests() {
  cached = null;
}
