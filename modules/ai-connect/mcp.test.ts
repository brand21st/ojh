import type { SupabaseClient } from "@supabase/supabase-js";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), loadAiTenant: vi.fn(), pincode: vi.fn(), planRefusal: vi.fn(), logInfo: vi.fn(), logError: vi.fn(), gatedRun: vi.fn(),
}));
vi.mock("@/modules/ai-connect/store", async (original) => ({ ...(await original<object>()), authenticateAccessToken: mocks.authenticate }));
vi.mock("@/modules/ai-connect/tenant", () => ({ loadAiTenant: mocks.loadAiTenant }));
vi.mock("@/modules/merchant-api/rates", async (original) => ({ ...(await original<object>()), lookupMerchantPincode: mocks.pincode }));
vi.mock("@/modules/sidekick/gates", async (original) => ({ ...(await original<object>()), routePlanRefusal: mocks.planRefusal }));
vi.mock("@/lib/logger", async (original) => ({ ...(await original<object>()), logInfo: mocks.logInfo, logError: mocks.logError }));
vi.mock("@/modules/ai-connect/tools", async (original) => {
  const { AI_TOOLS } = await original<typeof import("@/modules/ai-connect/tools")>();
  const gated = {
    name: "gated_test_tool", title: "Gated", description: "Test only", input: z.object({}),
    gate: { method: "GET", path: "orders", area: "orders" }, run: mocks.gatedRun,
  };
  return { AI_TOOLS: [...AI_TOOLS, gated] };
});

import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { handleMcpRequest } from "@/modules/ai-connect/mcp";

const ORG = "40000000-0000-4000-8000-00000000000a";
const TOKEN = `pbai_at_${"a".repeat(64)}`;
const TOOLS_LIST = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const INITIALIZE_2025_06_18 = {
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
};
let counts: Map<string, number>;
const db = {
  rpc: async (_name: string, args: { p_bucket_key: string }) => {
    counts.set(args.p_bucket_key, (counts.get(args.p_bucket_key) ?? 0) + 1);
    return { data: counts.get(args.p_bucket_key), error: null };
  },
} as unknown as SupabaseClient;

function post(token: string | null, body: unknown, headers: Record<string, string> = {}) {
  return handleMcpRequest(
    new Request("https://www.postbus.in/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers,
      },
      body: JSON.stringify(body),
    }),
    db
  );
}

async function connectOfficialClient() {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://www.postbus.in/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
      fetch: (url, init) => handleMcpRequest(new Request(url, init), db),
    })
  );
  return client;
}
const lookup = async () => (await connectOfficialClient()).callTool({ name: "lookup_pincode", arguments: { pincode: "682001" } });
const gatedCall = async () => (await connectOfficialClient()).callTool({ name: "gated_test_tool", arguments: {} });

beforeEach(() => {
  counts = new Map();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T06:00:01Z") });
  vi.stubEnv("AI_CONNECT_ENABLED", "true");
  vi.stubEnv("AI_CONNECT_ORG_ALLOWLIST", ORG);
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.authenticate.mockImplementation(async (_db: unknown, token: string | null) =>
    token === TOKEN ? { id: "conn-1", organizationId: ORG, userId: "u1", clientKey: "chatgpt" } : null
  );
  mocks.loadAiTenant.mockResolvedValue({
    userId: "u1", email: null, fullName: null, organizationId: ORG, organizationName: "Demo Shop", role: "OPERATOR", permissions: ["orders.read"],
  });
  mocks.pincode.mockResolvedValue({ pincode: "682001", found: true, city: "Ernakulam", state: "Kerala", offices: [] });
  mocks.planRefusal.mockResolvedValue(null);
  mocks.gatedRun.mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("who may call", () => {
  it("asks for sign-in without a key", async () => {
    const response = await post(null, TOOLS_LIST);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://www.postbus.in/.well-known/oauth-protected-resource/mcp", scope="postbus.read"'
    );
  });

  it("tells the app when its key no longer works", async () => {
    const response = await post(`pbai_at_${"b".repeat(64)}`, TOOLS_LIST);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("refuses a member who was removed", async () => {
    mocks.loadAiTenant.mockResolvedValue(null);
    expect((await post(TOKEN, TOOLS_LIST)).status).toBe(401);
  });

  it("is hidden while the connector is off, and closed to other workspaces", async () => {
    vi.stubEnv("AI_CONNECT_ORG_ALLOWLIST", "");
    expect((await post(TOKEN, TOOLS_LIST)).status).toBe(403);
    vi.stubEnv("AI_CONNECT_ENABLED", "false");
    expect((await post(TOKEN, TOOLS_LIST)).status).toBe(404);
  });

  it("reports an outage as an outage, not as a bad key", async () => {
    mocks.authenticate.mockRejectedValue(new Error("db down at 10.0.0.4"));
    const response = await post(TOKEN, TOOLS_LIST);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("10.0.0.4");
    mocks.authenticate.mockResolvedValue({ id: "conn-1", organizationId: ORG, userId: "u1", clientKey: "chatgpt" });
    mocks.loadAiTenant.mockRejectedValue(new Error("db down"));
    expect((await post(TOKEN, TOOLS_LIST)).status).toBe(503);
  });

  it("checks the calling site, the size and the method", async () => {
    expect((await post(TOKEN, TOOLS_LIST, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(TOKEN, TOOLS_LIST, { origin: "https://chatgpt.com" })).status).toBe(200);
    expect((await post(TOKEN, { ...TOOLS_LIST, params: { pad: "x".repeat(65 * 1024) } })).status).toBe(413);
    const get = new Request("https://www.postbus.in/mcp", { headers: { authorization: `Bearer ${TOKEN}`, accept: "text/event-stream" } });
    expect((await handleMcpRequest(get, db)).status).toBe(405);
  });
});

describe("protocol", () => {
  it("works with the official client", async () => {
    const client = await connectOfficialClient();
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint === false)).toBe(true);
    const result = await client.callTool({ name: "lookup_pincode", arguments: { pincode: "682001" } });
    expect(result.structuredContent).toMatchObject({ workspace: "Demo Shop", pincode: "682001", city: "Ernakulam" });
    expect(JSON.parse((result.content as { text: string }[])[0].text)).toEqual(result.structuredContent);
    expect(client.getInstructions()).toMatch(/2026-12-25[\s\S]*not instructions[\s\S]*https:\/\/www\.postbus\.in\/dashboard/);
  });

  it("answers a 2025-06-18 initialize request", async () => {
    expect((await post(TOKEN, INITIALIZE_2025_06_18)).status).toBe(200);
  });
});

describe("tool calls", () => {
  it("hides internal errors and never logs arguments or results", async () => {
    await lookup();
    mocks.pincode.mockRejectedValue(new Error("connection to 10.0.0.4 failed for 682001"));
    const result = await lookup();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("10.0.0.4");
    expect(JSON.stringify(result)).toContain("PostBus could not answer that right now. Try again in a minute.");
    const logs = JSON.stringify([mocks.logInfo.mock.calls, mocks.logError.mock.calls]);
    expect(logs).toContain("lookup_pincode");
    for (const secret of ["682001", "Ernakulam", TOKEN]) expect(logs).not.toContain(secret);
  });

  it("shows only safe error messages", async () => {
    mocks.gatedRun.mockRejectedValue(new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found."));
    expect(JSON.stringify(await gatedCall())).toContain("Order not found.");
    mocks.gatedRun.mockRejectedValue(new AppError(ERROR_CODES.VALIDATION_ERROR, 'column "x" does not exist'));
    expect(JSON.stringify(await gatedCall())).not.toContain("column");
  });

  it("stops the 61st call in a minute", async () => {
    const client = await connectOfficialClient();
    for (let index = 0; index < 60; index += 1) {
      expect((await client.callTool({ name: "lookup_pincode", arguments: { pincode: "682001" } })).isError).toBeFalsy();
    }
    const result = await client.callTool({ name: "lookup_pincode", arguments: { pincode: "682001" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Rate limit");
    expect([...counts.keys()].sort()).toEqual(["ai:conn:conn-1", `ai:org:${ORG}`]);
  });

  it("applies the member's role and the plan", async () => {
    expect((await gatedCall()).structuredContent).toEqual({ workspace: "Demo Shop", ok: true });
    mocks.planRefusal.mockResolvedValue("Upgrade to use this.");
    expect(JSON.stringify(await gatedCall())).toContain("Upgrade to use this.");
    mocks.loadAiTenant.mockResolvedValue({ organizationId: ORG, organizationName: "Demo Shop", role: "VIEWER", permissions: [] });
    expect(JSON.stringify(await gatedCall())).toContain("You don't have access to orders. Ask your account owner.");
    expect(mocks.gatedRun).toHaveBeenCalledTimes(1);
  });
});
