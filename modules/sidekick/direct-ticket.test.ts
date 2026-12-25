import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { ERROR_CODES } from "@/lib/api/errors";
import { memoryDb } from "@/modules/sidekick/memory-db.test-util";
import type { Permission } from "@/types/domain";

const getConfig = vi.hoisted(() => vi.fn(async () => ({ enabled: false, apiKey: "" })));
vi.mock("@/modules/openrouter/platform-config", () => ({ getPlatformOpenRouterConfig: getConfig, OPENROUTER_API_BASE: "https://ai.invalid" }));

import { proposeTicket } from "@/modules/sidekick/direct-ticket";
import { getThread } from "@/modules/sidekick/threads";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "66666666-6666-4666-8666-666666666666";
const OTHER = "77777777-7777-4777-8777-777777777777";
const THREAD = "55555555-5555-4555-8555-555555555555";
const PAGE = { path: "/dashboard/labels" };
const SUMMARY = "Labels do not print since this morning";

const tenant = (userId = USER) =>
  ({ userId, email: null, fullName: null, organizationId: ORG, organizationName: "Acme", role: "STAFF", permissions: [] as Permission[] }) as unknown as TenantContext;

let db: ReturnType<typeof memoryDb>;
const propose = (raw: unknown, who = tenant()) => proposeTicket({ supabase: {} as SupabaseClient, admin: db.client }, who, raw);
const messages = () => db.tables.sidekick_messages ?? [];

beforeEach(() => {
  db = memoryDb();
});

describe("proposeTicket", () => {
  it("creates one pending create_ticket card and no ticket", async () => {
    const out = await propose({ summary: SUMMARY, page: PAGE });
    expect(db.tables.sidekick_pending_actions).toHaveLength(1);
    expect(db.tables.sidekick_pending_actions[0]).toMatchObject({
      organization_id: ORG, user_id: USER, thread_id: out.threadId, kind: "create_ticket", payload: { summary: SUMMARY, page: PAGE },
    });
    expect(out.actions).toEqual([
      { actionId: db.tables.sidekick_pending_actions[0].id, kind: "create_ticket", preview: expect.objectContaining({ confirmLabel: "Create ticket" }), expiresAt: expect.any(String) },
    ]);
    expect(db.tables.sidekick_tickets ?? []).toHaveLength(0);
  });

  it("works when OpenRouter is not configured", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); }));
    await expect(propose({ summary: SUMMARY, page: PAGE })).resolves.toMatchObject({ actions: [{ kind: "create_ticket" }] });
    expect(getConfig).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("starts a thread and saves the summary as the merchant's message when threadId is missing", async () => {
    const out = await propose({ summary: SUMMARY, page: PAGE });
    expect(db.tables.sidekick_threads).toMatchObject([{ id: out.threadId, organization_id: ORG, created_by: USER, title: SUMMARY }]);
    expect(messages().map((m) => m.role)).toEqual(["user", "action"]);
    const shown = await getThread(db.client, tenant(), out.threadId);
    expect(shown.messages.map((m) => m.role)).toEqual(["user", "action"]);
    expect(shown.messages[1].content).toMatchObject({ kind: "create_ticket", status: "pending" });
  });

  it("does not repeat the merchant's last message, and saves a new problem", async () => {
    db.tables.sidekick_threads = [{ id: THREAD, organization_id: ORG, created_by: USER, title: "x" }];
    db.tables.sidekick_messages = [
      { id: "m1", organization_id: ORG, thread_id: THREAD, role: "user", content: { text: SUMMARY }, created_at: "2026-12-25T01:00:00.000Z" },
    ];
    await propose({ threadId: THREAD, summary: SUMMARY, page: PAGE });
    expect(messages().filter((m) => m.role === "user")).toHaveLength(1);
    await propose({ threadId: THREAD, summary: "Now the invoices fail too", page: PAGE });
    expect(messages().filter((m) => m.role === "user")).toHaveLength(2);
  });

  it("reopens a ticket the chat already has", async () => {
    db.tables.sidekick_threads = [{ id: THREAD, organization_id: ORG, created_by: USER, title: "x" }];
    db.tables.sidekick_tickets = [{ id: "k", organization_id: ORG, thread_id: THREAD, status: "resolved", resolved_at: "x" }];
    await propose({ threadId: THREAD, summary: SUMMARY, page: PAGE });
    expect(db.tables.sidekick_tickets[0]).toMatchObject({ status: "open", resolved_at: null });
  });

  it("rejects another user's thread", async () => {
    db.tables.sidekick_threads = [{ id: THREAD, organization_id: ORG, created_by: OTHER, title: "theirs" }];
    await expect(propose({ threadId: THREAD, summary: SUMMARY, page: PAGE })).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    expect(messages()).toHaveLength(0);
  });

  it("rejects a summary under 10 characters", async () => {
    await expect(propose({ summary: "help", page: PAGE })).rejects.toThrow();
  });
});
