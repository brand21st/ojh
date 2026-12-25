export type AiClientKey = "chatgpt" | "claude";

export type AiClient = { key: AiClientKey; name: string; host: string; clientId: string; redirectUri: string };

/**
 * The only apps that may connect. Each client ID is the app's published Client ID Metadata Document
 * address, and the values were read from those documents on 2026-12-25. They are pinned, so PostBus
 * never fetches an address a caller supplied and no app can register itself.
 */
export const AI_CLIENTS: readonly AiClient[] = [
  {
    key: "chatgpt",
    name: "ChatGPT",
    host: "chatgpt.com",
    clientId: "https://chatgpt.com/oauth/client.json",
    redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
  },
  {
    key: "claude",
    name: "Claude",
    host: "claude.ai",
    clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
  },
];

export function findAiClient(clientId: string | null | undefined): AiClient | null {
  return AI_CLIENTS.find((client) => client.clientId === clientId) ?? null;
}
