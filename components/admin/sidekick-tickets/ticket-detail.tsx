"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, LifeBuoy, Send } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatDate } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import {
  TICKET_STATUS_OPTIONS,
  TicketStatusBadge,
  type AdminTicketDetail,
  type TicketStatus,
} from "@/components/admin/sidekick-tickets/shared";
import { TicketTranscript } from "@/components/admin/sidekick-tickets/ticket-transcript";

/** Same limit as replySchema on the server. */
export const REPLY_MAX_CHARS = 4000;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="text-xs font-medium text-muted">{label}</p>
      <div className="break-words text-sm text-ink">{children}</div>
    </div>
  );
}

export function SidekickTicketDetail({ id }: { id: string }) {
  const client = useQueryClient();
  const [reply, setReply] = useState("");
  const queryKey = ["admin", "sidekick-ticket", id];

  const ticketQuery = useQuery({
    queryKey,
    queryFn: () => api<AdminTicketDetail>(`/api/admin/sidekick-tickets/${encodeURIComponent(id)}`),
  });

  function refresh() {
    client.invalidateQueries({ queryKey });
    client.invalidateQueries({ queryKey: ["admin", "sidekick-tickets"] });
  }

  const setStatus = useMutation({
    mutationFn: (status: TicketStatus) =>
      api(`/api/admin/sidekick-tickets/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
    onSuccess: () => {
      toast.success("Ticket status updated.");
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const sendReply = useMutation({
    mutationFn: (text: string) =>
      api(`/api/admin/sidekick-tickets/${encodeURIComponent(id)}/reply`, {
        method: "POST",
        body: JSON.stringify({ text }),
      }),
    onSuccess: () => {
      toast.success("Reply sent.");
      setReply("");
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const backLink = (
    <Link href="/admin/support-tickets" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
      <ArrowLeft className="size-4" aria-hidden />
      Support tickets
    </Link>
  );

  if (ticketQuery.isLoading) {
    return (
      <div className="space-y-5">
        {backLink}
        <EmptyState icon={LifeBuoy} title="Loading ticket" />
      </div>
    );
  }
  if (ticketQuery.error || !ticketQuery.data) {
    return (
      <div className="space-y-5">
        {backLink}
        <EmptyState
          icon={LifeBuoy}
          title="Could not load this ticket"
          description={ticketQuery.error instanceof Error ? ticketQuery.error.message : undefined}
        />
      </div>
    );
  }

  const { ticket, organization, creator, messages } = ticketQuery.data;
  const lastPage = [...messages].reverse().find((message) => message.role === "user" && message.pageContext?.path);
  const pagePath = ticket.pageContext?.path ?? lastPage?.pageContext?.path ?? null;
  const replyLength = reply.length;
  const replyTooLong = replyLength > REPLY_MAX_CHARS;
  const canSend = reply.trim().length > 0 && !replyTooLong && !sendReply.isPending;

  return (
    <div className="space-y-5">
      {backLink}
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <span className="font-mono">{ticket.publicNumber}</span>
            <TicketStatusBadge status={ticket.status} />
          </span>
        }
        description={ticket.summary || undefined}
        actions={
          <div className="flex items-center gap-2">
            <Label htmlFor="ticket-status" className="text-xs text-muted">
              Status
            </Label>
            <Select
              value={ticket.status}
              onValueChange={(value) => {
                if (value !== ticket.status) setStatus.mutate(value as TicketStatus);
              }}
              disabled={setStatus.isPending}
            >
              <SelectTrigger id="ticket-status" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TICKET_STATUS_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      />

      <Card>
        <CardContent className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-5">
          <Fact label="Organization">{organization.name || "—"}</Fact>
          <Fact label="Merchant">
            <p>{creator.fullName || "—"}</p>
            {creator.email ? <p className="text-xs text-muted">{creator.email}</p> : null}
          </Fact>
          <Fact label="Page they were on">
            {pagePath ? <span className="font-mono text-xs">{pagePath}</span> : "—"}
          </Fact>
          <Fact label="Created">{formatDate(ticket.createdAt, true)}</Fact>
          <Fact label="Updated">{formatDate(ticket.updatedAt, true)}</Fact>
        </CardContent>
      </Card>

      {ticket.summary ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Summary</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="whitespace-pre-wrap break-words text-sm text-ink">{ticket.summary}</p>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Conversation</CardTitle>
        </CardHeader>
        <CardContent>
          <TicketTranscript messages={messages} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Reply to the merchant</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Textarea
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            rows={4}
            placeholder="Your reply appears in the merchant's Sidekick panel. The ticket moves to Waiting on merchant."
            aria-label="Reply"
          />
          <div className="flex items-center justify-between gap-3">
            <span className={cn("text-xs tabular-nums", replyTooLong ? "font-medium text-red-600" : "text-muted")}>
              {replyLength}/{REPLY_MAX_CHARS}
            </span>
            <Button size="sm" disabled={!canSend} onClick={() => sendReply.mutate(reply.trim())}>
              <Send />
              {sendReply.isPending ? "Sending…" : "Send reply"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
