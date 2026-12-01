"use client";

import { Badge } from "@/components/ui/badge";

/** Mirrors TICKET_STATUSES in modules/sidekick/admin-tickets.ts. */
export type TicketStatus = "open" | "waiting_merchant" | "resolved";

export const TICKET_STATUS_OPTIONS: Array<{ value: TicketStatus; label: string }> = [
  { value: "open", label: "Open" },
  { value: "waiting_merchant", label: "Waiting on merchant" },
  { value: "resolved", label: "Resolved" },
];

export type TicketPageContext = { path?: string; entityType?: string; entityId?: string } | null;

/** One row of GET /api/admin/sidekick-tickets. */
export type AdminTicketRow = {
  id: string;
  organizationId: string;
  publicNumber: string;
  status: TicketStatus;
  summary: string;
  pageContext: TicketPageContext;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  organizationName: string | null;
  creatorName: string | null;
  creatorEmail: string | null;
};

export type AdminTicketList = {
  tickets: AdminTicketRow[];
  total: number;
  page: number;
  pageSize: number;
};

export type AdminTicketActionResult = {
  message: string;
  applied: string[];
  skipped: Array<{ label: string; reason: string }>;
};

export type AdminTicketCardStatus = "pending" | "running" | "done" | "failed" | "cancelled" | "expired";

export type AdminTicketToolCall = {
  name?: unknown;
  arguments?: unknown;
  ok?: unknown;
  error?: unknown;
};

/** One message of GET /api/admin/sidekick-tickets/:id, oldest first. */
export type AdminTicketMessage = {
  id: string;
  role: string;
  content: unknown;
  toolCalls: unknown;
  pageContext: TicketPageContext;
  createdAt: string;
  action: { status: AdminTicketCardStatus; result: AdminTicketActionResult | null } | null;
};

export type AdminTicketDetail = {
  ticket: AdminTicketRow & { assignedTo: string | null; createdBy: string; threadId: string };
  organization: { id: string; name: string | null };
  creator: { id: string; fullName: string | null; email: string | null };
  messages: AdminTicketMessage[];
};

const STATUS_BADGE: Record<TicketStatus, { label: string; variant: "warning" | "default" | "success" }> = {
  open: { label: "Open", variant: "warning" },
  waiting_merchant: { label: "Waiting on merchant", variant: "default" },
  resolved: { label: "Resolved", variant: "success" },
};

export function TicketStatusBadge({ status }: { status: string }) {
  const badge = STATUS_BADGE[status as TicketStatus] ?? { label: status, variant: "default" as const };
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

/** Short age: "just now", "12m ago", "3h ago", "5d ago", then months. */
export function shortAge(value: string, now = Date.now()) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "—";
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}
