import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { ERROR_CODES } from "@/lib/api/errors";
import { permissionForTenantRoute } from "@/lib/api/v1-permissions";
import { permissionsFor } from "@/lib/permissions/rbac";

const mocks = vi.hoisted(() => ({
  admin: { admin: true },
  askSidekick: vi.fn(async () => ({ threadId: "t", answer: "ok", actions: [], tools: [] })),
  proposeTicket: vi.fn(async () => ({ threadId: "t", actions: [] })),
  listThreads: vi.fn(async () => ({ threads: [] })),
  getThread: vi.fn(async () => ({ thread: {}, messages: [] })),
  unreadCount: vi.fn(async () => ({ unread: 0 })),
  confirmAction: vi.fn(async () => ({ status: "done" })),
  cancelAction: vi.fn(async () => ({ status: "cancelled" })),
}));

vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => mocks.admin }));
vi.mock("@/modules/sidekick/run", () => ({ askSidekick: mocks.askSidekick }));
vi.mock("@/modules/sidekick/direct-ticket", () => ({ proposeTicket: mocks.proposeTicket }));
vi.mock("@/modules/sidekick/threads", () => ({
  listThreads: mocks.listThreads,
  getThread: mocks.getThread,
  unreadCount: mocks.unreadCount,
}));
vi.mock("@/modules/sidekick/actions/execute", () => ({ confirmAction: mocks.confirmAction, cancelAction: mocks.cancelAction }));

const { handleSidekickRoutes } = await import("@/lib/api/v1/sidekick");

const ACTION = "88888888-8888-4888-8888-888888888888";
const THREAD = "55555555-5555-4555-8555-555555555555";
const userClient = { user: true } as unknown as SupabaseClient;
let ctx: TenantContext;
let userSeq = 0;

function call(method: string, path: string, body?: unknown) {
  const request = new NextRequest(`http://localhost/api/v1/${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { "content-type": "application/json" },
  });
  return handleSidekickRoutes(request, userClient, ctx, method, path.split("/"));
}

describe("Sidekick routes", () => {
  beforeEach(() => {
    vi.stubEnv("SIDEKICK_ENABLED", "true");
    // The rate limiter is process-wide; a fresh user per test keeps tests independent.
    userSeq += 1;
    ctx = {
      userId: `user-${userSeq}`,
      email: null,
      fullName: null,
      organizationId: "org-1",
      organizationName: "Org",
      role: "STAFF" as TenantContext["role"],
      permissions: permissionsFor("OWNER"),
    };
    for (const fn of Object.values(mocks)) if (typeof fn === "function") fn.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("ignores other roots", async () => {
    expect(await call("GET", "orders")).toBeNull();
  });

  it("404 when flag off", async () => {
    vi.stubEnv("SIDEKICK_ENABLED", "false");
    for (const [method, path] of [
      ["GET", "sidekick/threads"],
      ["GET", `sidekick/threads/${THREAD}`],
      ["GET", "sidekick/unread"],
      ["POST", "sidekick/ask"],
      ["POST", "sidekick/tickets"],
      ["POST", `sidekick/actions/${ACTION}/confirm`],
      ["POST", `sidekick/actions/${ACTION}/cancel`],
    ]) {
      await expect(call(method, path, method === "POST" ? {} : undefined)).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    }
    vi.stubEnv("SIDEKICK_ENABLED", "");
    await expect(call("GET", "sidekick/unread")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    expect(mocks.askSidekick).not.toHaveBeenCalled();
    expect(mocks.unreadCount).not.toHaveBeenCalled();
  });

  it("ask rate-limited after 20/min", async () => {
    const body = { question: "Hello", page: { path: "/dashboard" } };
    for (let i = 0; i < 20; i += 1) await expect(call("POST", "sidekick/ask", body)).resolves.toMatchObject({ answer: "ok" });
    await expect(call("POST", "sidekick/ask", body)).rejects.toMatchObject({ code: ERROR_CODES.RATE_LIMITED });
    expect(mocks.askSidekick).toHaveBeenCalledTimes(20);
    expect(mocks.askSidekick).toHaveBeenLastCalledWith({ supabase: userClient, admin: mocks.admin }, ctx, body);
  });

  it("sends ticket requests to proposeTicket and shares the question limit", async () => {
    const body = { summary: "Labels do not print", page: { path: "/dashboard" } };
    for (let i = 0; i < 20; i += 1) await expect(call("POST", "sidekick/tickets", body)).resolves.toEqual({ threadId: "t", actions: [] });
    expect(mocks.proposeTicket).toHaveBeenLastCalledWith({ supabase: userClient, admin: mocks.admin }, ctx, body);
    await expect(call("POST", "sidekick/tickets", body)).rejects.toMatchObject({ code: ERROR_CODES.RATE_LIMITED });
    await expect(call("POST", "sidekick/ask", { question: "Hello", page: { path: "/dashboard" } })).rejects.toMatchObject({ code: ERROR_CODES.RATE_LIMITED });
  });

  it("routes thread reads with the service role and the tenant", async () => {
    await call("GET", "sidekick/threads");
    expect(mocks.listThreads).toHaveBeenCalledWith(mocks.admin, ctx);
    await call("GET", `sidekick/threads/${THREAD}`);
    expect(mocks.getThread).toHaveBeenCalledWith(mocks.admin, ctx, THREAD);
    await call("GET", "sidekick/unread");
    expect(mocks.unreadCount).toHaveBeenCalledWith(mocks.admin, ctx);
  });

  it("confirms and cancels with both clients", async () => {
    await expect(call("POST", `sidekick/actions/${ACTION}/confirm`)).resolves.toEqual({ status: "done" });
    expect(mocks.confirmAction).toHaveBeenCalledWith({ supabase: userClient, admin: mocks.admin }, ctx, ACTION);
    await expect(call("POST", `sidekick/actions/${ACTION}/cancel`)).resolves.toEqual({ status: "cancelled" });
    expect(mocks.cancelAction).toHaveBeenCalledWith({ supabase: userClient, admin: mocks.admin }, ctx, ACTION);
  });

  it("treats a non-uuid id as not found", async () => {
    await expect(call("POST", "sidekick/actions/not-a-uuid/confirm")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    await expect(call("GET", "sidekick/threads/123")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    expect(mocks.confirmAction).not.toHaveBeenCalled();
    expect(mocks.getThread).not.toHaveBeenCalled();
  });

  it("404s unknown sidekick paths and methods", async () => {
    await expect(call("GET", "sidekick/ask")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    await expect(call("POST", `sidekick/actions/${ACTION}/delete`)).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    await expect(call("DELETE", `sidekick/threads/${THREAD}`)).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
  });

  it("needs no permission: open to every member", () => {
    expect(permissionForTenantRoute("POST", "sidekick/ask", ["sidekick", "ask"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "sidekick/threads", ["sidekick", "threads"])).toBeUndefined();
    expect(permissionForTenantRoute("POST", `sidekick/actions/${ACTION}/confirm`, ["sidekick", "actions", ACTION, "confirm"])).toBeUndefined();
  });
});
