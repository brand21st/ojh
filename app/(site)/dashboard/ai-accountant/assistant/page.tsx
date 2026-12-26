"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus, Send, Sparkles, Wrench } from "lucide-react";
import { Meter, Tile } from "@/components/ai-accountant/look";
import { books, threadsQuery } from "@/components/ai-accountant/queries";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";

type Thread = { id: string; title: string | null; updated_at: string };
type Message = { id: string; role: "user" | "assistant"; content: { text?: string }; tool_calls?: Array<{ name: string; ok: boolean }> | null };
type Quota = { included: number; used: number; remaining: number };

const SUGGESTIONS = [
  "What was my net profit last month?",
  "How much GST will I owe for last month?",
  "Which COD remittances need my attention?",
  "What are my biggest expenses this financial year?",
  "Compare revenue and profit month by month this year.",
];

const TOOL_LABELS: Record<string, string> = {
  get_books_status: "Books status",
  get_profit_and_loss: "Profit & loss",
  get_cashflow: "Cash flow",
  get_balance_sheet: "Balance sheet",
  get_trial_balance: "Trial balance",
  get_gst_summary: "GST summary",
  get_cod_status: "COD status",
  list_top_expenses: "Expenses",
  get_order_profit: "Order profit",
};

const noopSubscribe = () => () => {};

/** ?q= from the overview's quick questions; "" on the server so hydration matches. */
function useQuickQuestion() {
  return useSyncExternalStore(
    noopSubscribe,
    () => (new URLSearchParams(window.location.search).get("q") ?? "").slice(0, 1000),
    () => ""
  );
}

export default function AssistantPage() {
  const client = useQueryClient();
  const quick = useQuickQuestion();
  const [threadId, setThreadId] = useState<string | null>(null);
  // The quick question pre-fills the box until the user types; it is never auto-sent.
  const [draft, setDraft] = useState<string | null>(null);
  const question = draft ?? quick;
  const setQuestion = (value: string) => setDraft(value);
  const [pending, setPending] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const threads = useQuery(threadsQuery<{ threads: Thread[]; quota: Quota }>());
  const thread = useQuery({
    ...books<{ messages: Message[] }>(["thread", threadId ?? undefined], `/assistant/threads/${threadId}`),
    enabled: Boolean(threadId),
  });
  const ask = useMutation({
    mutationFn: (text: string) =>
      api<{ threadId: string; answer: string; quota: Quota }>("/api/v1/ai-accountant/assistant", {
        method: "POST",
        body: JSON.stringify({ question: text, threadId: threadId ?? undefined }),
      }),
    onMutate: (text) => setPending(text),
    onSuccess: (data) => {
      setThreadId(data.threadId);
      setQuestion("");
      client.invalidateQueries({ queryKey: ["ai-accountant", "threads"] });
      client.invalidateQueries({ queryKey: ["ai-accountant", "thread", data.threadId] });
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => setPending(null),
  });
  const messages = threadId ? thread.data?.messages ?? [] : [];
  const quota = threads.data?.quota;
  const exhausted = quota ? quota.remaining <= 0 : false;

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending]);

  const submit = (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length >= 3 && !ask.isPending) ask.mutate(trimmed);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
      <Card className="h-fit">
        <CardContent className="space-y-2 p-3">
          <Button size="sm" variant="secondary" className="w-full" onClick={() => setThreadId(null)}>
            <Plus className="size-4" /> New question
          </Button>
          {quota ? (
            <div className="px-1 py-2">
              <Meter share={quota.remaining / Math.max(1, quota.included)} />
              <p className="mt-1 text-xs text-muted">
                {quota.remaining} of {quota.included} questions left this period
              </p>
            </div>
          ) : null}
          <div className="max-h-[420px] space-y-0.5 overflow-y-auto">
            {(threads.data?.threads ?? []).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setThreadId(t.id)}
                className={cn("block min-h-10 w-full truncate rounded-lg px-2 text-left text-sm transition-colors", threadId === t.id ? "acct-active font-medium" : "text-muted hover:text-ink")}
              >
                {t.title || "Untitled"}
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card className="flex min-h-[560px] flex-col">
        <CardContent className="flex flex-1 flex-col gap-4 p-4">
          <div className="flex-1 space-y-4 overflow-y-auto">
            {!messages.length && !pending ? (
              <div className="space-y-4 py-6">
                <div className="flex items-center gap-3 text-ink">
                  <Tile icon={Sparkles} className="size-10 rounded-xl" />
                  <p className="text-base font-semibold">Ask about your books</p>
                </div>
                <p className="max-w-xl text-sm text-muted">
                  Answers come only from your PostBus ledger, GST drafts, COD reconciliation and expenses. Unverified figures are flagged, and GST answers are drafts to confirm with your CA.
                </p>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" disabled={exhausted || ask.isPending} onClick={() => submit(s)} className="acct-hover min-h-11 rounded-2xl border border-border px-4 py-2 text-left text-sm text-ink disabled:opacity-50 sm:min-h-10">
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {messages.map((message) => (
              <div key={message.id} className={cn("acct-rise flex", message.role === "user" ? "justify-end" : "justify-start")}>
                <div className={cn("max-w-[85%] rounded-2xl px-4 py-2.5 text-sm", message.role === "user" ? "acct-tile" : "acct-tint border text-ink")}>
                  <p className="whitespace-pre-wrap">{message.content?.text}</p>
                  {message.role === "assistant" && message.tool_calls?.length ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {message.tool_calls.map((call, i) => (
                        <span key={i} className="inline-flex items-center gap-1 rounded-full bg-surface-soft px-2 py-0.5 text-[11px] text-muted">
                          <Wrench className="size-3" />
                          {TOOL_LABELS[call.name] ?? call.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
            {pending ? (
              <>
                <div className="flex justify-end">
                  <div className="acct-tile acct-rise max-w-[85%] rounded-2xl px-4 py-2.5 text-sm">{pending}</div>
                </div>
                <div className="flex justify-start">
                  <div role="status" className="acct-tint acct-rise flex items-center gap-2 rounded-2xl border px-4 py-2.5 text-sm text-muted">
                    Checking your books
                    <span aria-hidden className="flex gap-1">
                      {[0, 1, 2].map((dot) => (
                        <span key={dot} className="acct-dot acct-fill size-1.5 rounded-full" />
                      ))}
                    </span>
                  </div>
                </div>
              </>
            ) : null}
            <div ref={bottom} />
          </div>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              submit(question);
            }}
          >
            <Textarea
              rows={2}
              value={question}
              maxLength={1000}
              disabled={exhausted}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit(question);
                }
              }}
              placeholder={exhausted ? "You have used this period's questions." : "Ask about profit, GST, COD or expenses…"}
            />
            <Button type="submit" size="icon" aria-label="Send" disabled={exhausted || ask.isPending || question.trim().length < 3}>
              <Send className="size-4" />
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
