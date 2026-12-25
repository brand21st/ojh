import { publicAppOrigin } from "@/lib/auth/urls";

/** AI apps compare these as exact text, so none may gain a trailing slash. */
export function aiConnectUrls() {
  const issuer = publicAppOrigin();
  return {
    issuer,
    mcp: `${issuer}/mcp`,
    authorize: `${issuer}/oauth/authorize`,
    token: `${issuer}/api/oauth/token`,
    resourceMetadata: `${issuer}/.well-known/oauth-protected-resource/mcp`,
  };
}
