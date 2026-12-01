import type { NextRequest } from "next/server";
import type { createAdminClient } from "@/lib/supabase/admin";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { AdminContext } from "@/lib/api/admin-context";
import { writeBillingAudit } from "@/modules/billing/audit";
import {
  getTicket,
  listTickets,
  listTicketsSchema,
  replySchema,
  replyToTicket,
  setTicketStatus,
  statusBodySchema,
} from "@/modules/sidekick/admin-tickets";

function ip(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
}

/**
 * /api/admin/sidekick-tickets. Platform-admin auth (requirePlatformAdmin) has already run in the
 * admin route before handleAdminRoutes dispatches here.
 *   GET    sidekick-tickets?status=&q=&page=
 *   GET    sidekick-tickets/:id
 *   POST   sidekick-tickets/:id/reply   { text }
 *   PATCH  sidekick-tickets/:id         { status }
 */
export async function handleAdminSidekickTickets(
  request: NextRequest,
  supabase: ReturnType<typeof createAdminClient>,
  ctx: AdminContext,
  slugs: string[],
  method: string
) {
  if (method === "GET" && slugs.length === 0) {
    const params = request.nextUrl.searchParams;
    const query = listTicketsSchema.parse({
      status: params.get("status") || undefined,
      q: params.get("q") || undefined,
      page: params.get("page") || undefined,
    });
    return listTickets(supabase, query);
  }

  const ticketId = slugs[0];
  if (!ticketId) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");

  if (method === "GET" && slugs.length === 1) return getTicket(supabase, ticketId);

  if (method === "POST" && slugs.length === 2 && slugs[1] === "reply") {
    const body = replySchema.parse(await request.json());
    const out = await replyToTicket(supabase, ctx.userId, ticketId, body.text);
    await writeBillingAudit(supabase, {
      actorId: ctx.userId,
      actorType: "SUPER_ADMIN",
      action: "sidekick_ticket.replied",
      targetType: "sidekick_ticket",
      targetId: ticketId,
      organizationId: out.ticket.organizationId,
      ip: ip(request),
      metadata: { publicNumber: out.ticket.publicNumber, messageId: out.message.id },
    });
    return out;
  }

  if (method === "PATCH" && slugs.length === 1) {
    const body = statusBodySchema.parse(await request.json());
    const ticket = await setTicketStatus(supabase, ticketId, body.status);
    await writeBillingAudit(supabase, {
      actorId: ctx.userId,
      actorType: "SUPER_ADMIN",
      action: "sidekick_ticket.status_changed",
      targetType: "sidekick_ticket",
      targetId: ticketId,
      organizationId: ticket.organizationId,
      ip: ip(request),
      metadata: { publicNumber: ticket.publicNumber, status: ticket.status },
    });
    return ticket;
  }

  throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
}
