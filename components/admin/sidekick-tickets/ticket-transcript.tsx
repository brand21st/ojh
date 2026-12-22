"use client";

import { CheckCircle2, CircleSlash, Clock, Loader2, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  AdminTicketActionResult,
  AdminTicketCardStatus,
  AdminTicketMessage,
  AdminTicketToolCall,
} from "@/components/admin/sidekick-tickets/shared";

/** Tool-call arguments longer than this are cut in the "What Sidekick checked" panel. */
export const TOOL_ARGS_MAX_CHARS = 2000;

const ROLE_LABEL: Record<string, string> = {
  user: "Merchant",
  assistant: "Sidekick",
  admin: "PostBus team",
};

const CARD_BADGE: Record<AdminTicketCardStatus, { label: string; variant: "success" | "error" | "warning" | "default" }> = {
  pending: { label: "Waiting for merchant", variant: "warning" },
  running: { label: "Running", variant: "warning" },
  done: { label: "Done", variant: "success" },
  failed: { label: "Failed", variant: "error" },
  cancelled: { label: "Cancelled", variant: "default" },
  expired: { label: "Expired", variant: "default" },
};

type Row = Record<string, unknown>;

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function textOf(content: unknown) {
  const text = asRow(content).text;
  return typeof text === "string" ? text : "";
}

/** JSON of a tool call's arguments, cut to TOOL_ARGS_MAX_CHARS. */
export function formatToolArgs(args: unknown) {
  let json: string;
  try {
    json = JSON.stringify(args ?? {}, null, 2) ?? "";
  } catch {
    json = String(args);
  }
  return json.length > TOOL_ARGS_MAX_CHARS ? `${json.slice(0, TOOL_ARGS_MAX_CHARS)}\n… (truncated)` : json;
}

function toolCallsOf(value: unknown): AdminTicketToolCall[] {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : [];
}

function resultOf(value: unknown): AdminTicketActionResult | null {
  const row = asRow(value);
  if (typeof row.message !== "string") return null;
  return {
    message: row.message,
    applied: Array.isArray(row.applied) ? row.applied.map(String) : [],
    skipped: Array.isArray(row.skipped)
      ? row.skipped.map((item) => ({ label: String(asRow(item).label ?? ""), reason: String(asRow(item).reason ?? "") }))
      : [],
  };
}

function ToolCalls({ calls }: { calls: AdminTicketToolCall[] }) {
  if (calls.length === 0) return null;
  return (
    <details className="mt-2 rounded-lg border border-border bg-surface text-xs" data-tool-calls>
      <summary className="cursor-pointer select-none px-2.5 py-1.5 font-medium text-muted">
        What Sidekick checked ({calls.length})
      </summary>
      <ul className="space-y-2 border-t border-border px-2.5 py-2">
        {calls.map((call, index) => (
          <li key={index} className="space-y-1">
            <p className="flex items-center gap-2">
              <span className="font-mono font-medium text-ink">{String(call.name ?? "unknown")}</span>
              {call.ok === false ? <Badge variant="error">Error</Badge> : null}
            </p>
            {call.ok === false && call.error ? <p className="text-red-700">{String(call.error)}</p> : null}
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface-soft p-2 font-mono text-[11px] text-ink">
              {formatToolArgs(call.arguments)}
            </pre>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ResultBlock({ status, result }: { status: AdminTicketCardStatus; result: AdminTicketActionResult }) {
  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border p-2.5",
        status === "failed" ? "border-red-200 bg-red-50/60 dark:border-red-900/50 dark:bg-red-950/20" : "border-border bg-surface"
      )}
    >
      <p className="flex gap-2 text-xs text-ink">
        {status === "done" ? (
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-hidden />
        ) : status === "failed" ? (
          <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" aria-hidden />
        ) : (
          <Loader2 className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
        )}
        <span>{result.message}</span>
      </p>
      {result.applied.length > 0 ? (
        <ul className="space-y-0.5 pl-5 text-xs text-ink">
          {result.applied.map((label, index) => (
            <li key={`${label}-${index}`} className="list-disc">
              {label}
            </li>
          ))}
        </ul>
      ) : null}
      {result.skipped.length > 0 ? (
        <ul className="space-y-1">
          {result.skipped.map((item, index) => (
            <li key={`${item.label}-${index}`} className="flex gap-2 text-xs">
              <CircleSlash className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
              <span>
                <span className="font-medium text-ink">{item.label}</span>
                <span className="text-muted"> — {item.reason}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A proposal card (or an outcome row) with its live status and result. Read-only. */
function ActionCardView({ message }: { message: AdminTicketMessage }) {
  const content = asRow(message.content);
  const preview = asRow(content.preview);
  const isProposal = typeof preview.title === "string";
  const storedStatus = typeof content.status === "string" ? (content.status as AdminTicketCardStatus) : "expired";
  const status = message.action?.status ?? storedStatus;
  const result = message.action?.result ?? resultOf(content.result);
  const badge = CARD_BADGE[status] ?? CARD_BADGE.expired;
  const items = Array.isArray(preview.items) ? preview.items.map(asRow) : [];
  const kind = typeof content.kind === "string" ? content.kind : "action";

  return (
    <div className="space-y-2 rounded-xl border border-border bg-card p-3 shadow-sm" data-ticket-action data-status={status}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
            {isProposal ? "Sidekick proposed" : "Merchant decision"}
          </p>
          <p className="text-sm font-semibold text-ink">{isProposal ? String(preview.title) : kind}</p>
        </div>
        <Badge variant={badge.variant} className="shrink-0">
          {status === "expired" ? <Clock className="mr-1 size-3" aria-hidden /> : null}
          {badge.label}
        </Badge>
      </div>
      {items.length > 0 ? (
        <ul className="space-y-1">
          {items.map((item, index) => (
            <li key={index} className="text-xs">
              <span className="font-medium text-ink">{String(item.label ?? "")}</span>
              {item.detail ? <span className="text-muted"> — {String(item.detail)}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {result ? <ResultBlock status={status} result={result} /> : null}
    </div>
  );
}

/**
 * The ticket's whole conversation, oldest first: merchant, Sidekick (with its tool calls collapsed),
 * PostBus team replies and action cards. Everything renders as React text; links stay plain text.
 */
export function TicketTranscript({ messages }: { messages: AdminTicketMessage[] }) {
  if (messages.length === 0) {
    return <p className="text-sm text-muted">No messages in this conversation.</p>;
  }
  return (
    <ol className="space-y-3">
      {messages.map((message) => {
        if (message.role === "action") {
          return (
            <li key={message.id} className="max-w-[85%]">
              <ActionCardView message={message} />
              <p className="mt-1 text-[11px] text-muted">{formatDate(message.createdAt, true)}</p>
            </li>
          );
        }
        const label = ROLE_LABEL[message.role] ?? message.role;
        const isMerchant = message.role === "user";
        const isTeam = message.role === "admin";
        const pagePath = isMerchant ? message.pageContext?.path : undefined;
        return (
          <li
            key={message.id}
            className={cn("flex flex-col", isMerchant ? "items-end" : "items-start")}
            data-role={message.role}
          >
            <div
              className={cn(
                "max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm",
                isMerchant && "bg-brand/10 text-ink",
                message.role === "assistant" && "border border-border bg-card text-ink",
                isTeam && "border border-emerald-200 bg-emerald-50 text-ink dark:border-emerald-900/50 dark:bg-emerald-950/20"
              )}
            >
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted" data-role-label>
                {label}
              </p>
              <p className="whitespace-pre-wrap break-words">{textOf(message.content)}</p>
              {message.role === "assistant" ? <ToolCalls calls={toolCallsOf(message.toolCalls)} /> : null}
            </div>
            <p className="mt-1 text-[11px] text-muted">
              {formatDate(message.createdAt, true)}
              {pagePath ? ` · on ${pagePath}` : ""}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
