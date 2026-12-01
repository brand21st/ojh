import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  listTickets: vi.fn(async () => ({ tickets: [], total: 0, page: 1, pageSize: 20 })),
  getTicket: vi.fn(async () => ({ ticket: { id: "t" } })),
  replyToTicket: vi.fn(async () => ({ message: { id: "m" }, ticket: { organizationId: "o", publicNumber: "PBS-2026-0001" } })),
  setTicketStatus: vi.fn(async () => ({ organizationId: "o", publicNumber: "PBS-2026-0001", status: "resolved" })),
  audit: vi.fn(async () => undefined),
}));

vi.mock("@/modules/sidekick/admin-tickets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/sidekick/admin-tickets")>();
  return { ...actual, listTickets: mocks.listTickets, getTicket: mocks.getTicket, replyToTicket: mocks.replyToTicket, setTicketStatus: mocks.setTicketStatus };
});
vi.mock("@/modules/billing/audit", () => ({ writeBillingAudit: mocks.audit }));

const { handleAdminSidekickTickets } = await import("@/lib/api/admin/sidekick-tickets");

const ID = "44444444-4444-4444-8444-444444444444";
const ctx = { userId: "admin-1", email: "admin@example.com" };
const supabase = {} as never;
const url = (path: string) => `http://localhost/api/admin/sidekick-tickets${path}`;
const json = (path: string, method: string, body: unknown) =>
  new NextRequest(url(path), { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeEach(() => vi.clearAllMocks());

describe("admin sidekick-tickets routes", () => {
  it("lists with filters", async () => {
    await handleAdminSidekickTickets(new NextRequest(url("?status=open&q=acme&page=2")), supabase, ctx, [], "GET");
    expect(mocks.listTickets).toHaveBeenCalledWith(supabase, { status: "open", q: "acme", page: 2 });
    await expect(handleAdminSidekickTickets(new NextRequest(url("?status=closed")), supabase, ctx, [], "GET")).rejects.toThrow();
  });

  it("gets one ticket", async () => {
    await handleAdminSidekickTickets(new NextRequest(url(`/${ID}`)), supabase, ctx, [ID], "GET");
    expect(mocks.getTicket).toHaveBeenCalledWith(supabase, ID);
  });

  it("replies as the admin user and audits it", async () => {
    await handleAdminSidekickTickets(json(`/${ID}/reply`, "POST", { text: " Fixed " }), supabase, ctx, [ID, "reply"], "POST");
    expect(mocks.replyToTicket).toHaveBeenCalledWith(supabase, "admin-1", ID, "Fixed");
    expect(mocks.audit).toHaveBeenCalledWith(supabase, expect.objectContaining({ actorId: "admin-1", action: "sidekick_ticket.replied", targetId: ID }));
    await expect(
      handleAdminSidekickTickets(json(`/${ID}/reply`, "POST", { text: "   " }), supabase, ctx, [ID, "reply"], "POST")
    ).rejects.toThrow();
    expect(mocks.replyToTicket).toHaveBeenCalledTimes(1);
  });

  it("patches status", async () => {
    await handleAdminSidekickTickets(json(`/${ID}`, "PATCH", { status: "resolved" }), supabase, ctx, [ID], "PATCH");
    expect(mocks.setTicketStatus).toHaveBeenCalledWith(supabase, ID, "resolved");
    await expect(handleAdminSidekickTickets(json(`/${ID}`, "PATCH", { status: "closed" }), supabase, ctx, [ID], "PATCH")).rejects.toThrow();
  });

  it("unknown route → not found", async () => {
    await expect(handleAdminSidekickTickets(new NextRequest(url(`/${ID}/x`)), supabase, ctx, [ID, "x"], "DELETE")).rejects.toMatchObject({
      code: "RESOURCE_NOT_FOUND",
    });
  });
});
