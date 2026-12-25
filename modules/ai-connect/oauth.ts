import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { findAiClient, type AiClient } from "@/modules/ai-connect/clients";
import { AI_SCOPE, AiGrantError, exchangeCode, refreshTokens, type AiTokenPair } from "@/modules/ai-connect/store";
import { aiConnectUrls } from "@/modules/ai-connect/urls";

/** The OAuth 2.1 side of the connector: metadata, the authorize request check, and the token endpoint. */

/**
 * Every connection gets a refresh key. ChatGPT looks for this name to know that, and may otherwise
 * let the connection lapse after an hour. It is about the sign-in, not the data, so only the
 * sign-in metadata lists it.
 */
const OFFLINE_SCOPE = "offline_access";

const MAX_BODY_BYTES = 16 * 1024;

export function protectedResourceMetadata(): Record<string, unknown> {
  const urls = aiConnectUrls();
  return {
    resource: urls.mcp,
    authorization_servers: [urls.issuer],
    scopes_supported: [AI_SCOPE],
    bearer_methods_supported: ["header"],
  };
}

export function authorizationServerMetadata(): Record<string, unknown> {
  const urls = aiConnectUrls();
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [AI_SCOPE, OFFLINE_SCOPE],
  };
}

/** Metadata is public and holds no secrets, so any origin may read it. */
export function metadataResponse(body: Record<string, unknown>) {
  return Response.json(body, { headers: { "Access-Control-Allow-Origin": "*" } });
}

export type AuthorizeRequest = { client: AiClient; state: string | null; codeChallenge: string };
export type AuthorizeCheck =
  | { ok: true; request: AuthorizeRequest }
  | { ok: false; show: string }
  | { ok: false; redirect: string };

export function authorizeRedirect(client: AiClient, state: string | null, result: { code: string } | { error: string }) {
  const url = new URL(client.redirectUri);
  for (const [name, value] of Object.entries(result)) url.searchParams.set(name, value);
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", aiConnectUrls().issuer);
  return url.toString();
}

export function checkAuthorizeRequest(params: URLSearchParams): AuthorizeCheck {
  const client = findAiClient(params.get("client_id"));
  // Until both are known to be right there is nowhere safe to send the seller, so the fault is shown.
  if (!client) return { ok: false, show: "Only ChatGPT and Claude are supported." };
  if (params.get("redirect_uri") !== client.redirectUri) {
    return { ok: false, show: `The return address in this link is not ${client.name}'s. Start again from ${client.name}.` };
  }

  const state = params.get("state");
  const refuse = (error: string): AuthorizeCheck => ({ ok: false, redirect: authorizeRedirect(client, state, { error }) });
  const codeChallenge = params.get("code_challenge") ?? "";
  const resource = params.get("resource");
  if (params.get("response_type") !== "code") return refuse("unsupported_response_type");
  if (params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) return refuse("invalid_request");
  if (resource !== null && resource !== aiConnectUrls().mcp) return refuse("invalid_target");
  return { ok: true, request: { client, state, codeChallenge } };
}

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

function tokenError(status: number, error: string, description: string) {
  return Response.json({ error, error_description: description }, { status, headers: NO_STORE });
}

async function readForm(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded")) return null;
  // Anyone can call this address, and a declared size can be missing or false, so count what arrives.
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
    size += part.value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader!.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(part.value, { stream: true });
  }
  return new URLSearchParams(text + decoder.decode());
}

export async function handleTokenRequest(request: Request, db: SupabaseClient): Promise<Response> {
  const form = await readForm(request);
  if (!form) return tokenError(400, "invalid_request", "Send the request as form fields.");

  const client = findAiClient(form.get("client_id"));
  if (!client) return tokenError(401, "invalid_client", "Unknown client_id.");
  const resource = form.get("resource");
  if (resource !== null && resource !== aiConnectUrls().mcp) return tokenError(400, "invalid_target", "Unknown resource.");

  const grantType = form.get("grant_type");
  let issue: () => Promise<AiTokenPair>;
  if (grantType === "authorization_code") {
    const [code, redirectUri, codeVerifier] = [form.get("code"), form.get("redirect_uri"), form.get("code_verifier")];
    if (!code || !redirectUri || !codeVerifier) {
      return tokenError(400, "invalid_request", "code, redirect_uri and code_verifier are required.");
    }
    issue = () => exchangeCode(db, { code, client, redirectUri, codeVerifier });
  } else if (grantType === "refresh_token") {
    const refreshToken = form.get("refresh_token");
    if (!refreshToken) return tokenError(400, "invalid_request", "refresh_token is required.");
    issue = () => refreshTokens(db, { refreshToken, client });
  } else if (grantType) {
    return tokenError(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  } else {
    return tokenError(400, "invalid_request", "grant_type is required.");
  }

  try {
    const pair = await issue();
    return Response.json(
      {
        access_token: pair.accessToken,
        refresh_token: pair.refreshToken,
        token_type: "Bearer",
        expires_in: pair.expiresIn,
        scope: `${AI_SCOPE} ${OFFLINE_SCOPE}`,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    if (error instanceof AiGrantError) return tokenError(400, "invalid_grant", "Connect PostBus again.");
    logError("ai_connect.token_failed", { client: client.key, message: error instanceof Error ? error.message : "unknown" });
    return tokenError(503, "temporarily_unavailable", "PostBus is not available right now. Try again.");
  }
}
