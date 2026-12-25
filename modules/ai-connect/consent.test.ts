import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({ startConnection: vi.fn(), listConnectableWorkspaces: vi.fn(), audit: vi.fn() }));
vi.mock("@/modules/ai-connect/store", async (original) => ({
  ...(await original<object>()),
  startConnection: mocks.startConnection,
}));
vi.mock("@/modules/ai-connect/tenant", () => ({ listConnectableWorkspaces: mocks.listConnectableWorkspaces }));

import { AI_CLIENTS } from "@/modules/ai-connect/clients";
import { handleConsent } from "@/modules/ai-connect/consent";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const USER = "40000000-0000-4000-8000-0000000000aa";
const CONNECTION = "40000000-0000-4000-8000-0000000000c1";
const [CHATGPT] = AI_CLIENTS;
const VALID_QUERY = new URLSearchParams({
  response_type: "code", client_id: CHATGPT.clientId, redirect_uri: CHATGPT.redirectUri, state: "s1",
  code_challenge: "A".repeat(43), code_challenge_method: "S256", resource: "https://www.postbus.in/mcp",
}).toString();
const db = { from: (table: string) => ({ insert: (row: unknown) => mocks.audit(table, row) }) } as unknown as SupabaseClient;

function consent(body: unknown, options: { userId?: string | null; origin?: string | null } = {}) {
  const { userId = USER, origin = "https://www.postbus.in" } = options;
  const headers = new Headers({ "content-type": "application/json" });
  if (origin) headers.set("origin", origin);
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return handleConsent(new Request("https://www.postbus.in/api/oauth/consent", { method: "POST", headers, body: text }), { db, userId });
}

beforeEach(() => {
  mocks.startConnection.mockReset().mockResolvedValue({ connectionId: CONNECTION, code: "pbai_ac_test" });
  mocks.listConnectableWorkspaces.mockReset().mockResolvedValue([{ id: ORG, name: "Demo Shop" }]);
  mocks.audit.mockReset().mockResolvedValue({ error: null });
});

describe("consent", () => {
  it("allows a member's workspace and returns the code to the app", async () => {
    const response = await consent({ decision: "allow", organization_id: ORG, query: VALID_QUERY });
    const url = new URL((await response.json()).redirect_to);
    expect(url.origin).toBe("https://chatgpt.com");
    expect(url.searchParams.get("code")).toBe("pbai_ac_test");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("iss")).toBe("https://www.postbus.in");
    expect(mocks.startConnection).toHaveBeenCalledWith(db, {
      organizationId: ORG, userId: USER, client: CHATGPT, codeChallenge: "A".repeat(43),
    });
    expect(mocks.audit).toHaveBeenCalledWith("audit_logs", {
      organization_id: ORG, actor_id: USER, action: "ai_connection.created",
      entity_type: "ai_connection", entity_id: CONNECTION, after: { app: "chatgpt" },
    });
  });

  it("sends access_denied on Cancel and creates nothing", async () => {
    const response = await consent({ decision: "cancel", query: VALID_QUERY });
    expect(new URL((await response.json()).redirect_to).searchParams.get("error")).toBe("access_denied");
    expect(mocks.startConnection).not.toHaveBeenCalled();
  });

  it("refuses another workspace, a signed-out user and another site", async () => {
    const allow = { decision: "allow", organization_id: ORG, query: VALID_QUERY };
    expect((await consent({ ...allow, organization_id: OTHER_ORG })).status).toBe(403);
    expect((await consent(allow, { userId: null })).status).toBe(401);
    expect((await consent(allow, { origin: "https://evil.example" })).status).toBe(403);
    expect((await consent(allow, { origin: null })).status).toBe(403);
    expect(mocks.startConnection).not.toHaveBeenCalled();
  });

  it("checks the app's request again and refuses unreadable bodies", async () => {
    const forged = VALID_QUERY.replace("connector_platform_oauth_redirect", "other");
    expect((await consent({ decision: "allow", organization_id: ORG, query: forged })).status).toBe(400);
    expect((await consent({ decision: "allow", organization_id: ORG, query: VALID_QUERY.replace("S256", "plain") })).status).toBe(400);
    expect((await consent({ decision: "maybe", organization_id: ORG, query: VALID_QUERY })).status).toBe(400);
    expect((await consent("not json")).status).toBe(400);
    expect(mocks.startConnection).not.toHaveBeenCalled();
  });
});
