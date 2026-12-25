"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Headset, History, Loader2, SquarePen, X } from "lucide-react";
import { toast } from "sonner";
import { RechargeDialog } from "@/components/wallet/recharge-dialog";
import { AiMark } from "@/components/ui/ai-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { SidekickActionResult, SidekickCardStatus } from "@/components/sidekick/action-card";
import { sendQuestion, type AskBody, type AskResponse } from "@/components/sidekick/ask-client";
import { withLocalAnswer, type AskedAction, type LocalAnswer } from "@/components/sidekick/local-answer";
import { MessageList, type SidekickMessage } from "@/components/sidekick/message-list";
import {
  SIDEKICK_UNREAD_KEY,
  consumeSidekickFocusRequest,
  setSidekickOpen,
  useSidekickOpen,
  useSidekickUnread,
} from "@/components/sidekick/sidekick-launcher";
import { suggestionsFor } from "@/components/sidekick/suggestions";
import { usePageContext } from "@/components/sidekick/use-page-context";
import { ApiError, api } from "@/lib/hooks/use-api";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { RechargeLimits } from "@/modules/wallet/recharge-quote";

const TEAM_HINT = "Type your problem here, then tap Talk to PostBus team.";
const TEAM_SUMMARY_MIN = 10;
/** The open chat, kept per browser tab so a reload returns to it. */
const THREAD_STORAGE_KEY = "postbus.sidekick.thread";
const QUESTION_MAX = 1000;
const NOW_TICK_MS = 30_000;

type ThreadSummary = { id: string; title: string; createdAt: string; updatedAt: string; unread: boolean };
type ThreadDetail = {
  thread: { id: string; title: string; createdAt: string; updatedAt: string };
  ticket: { publicNumber: string; status: string } | null;
  messages: SidekickMessage[];
};
type TicketResponse = { threadId: string; actions: AskedAction[] };
type FailedQuestion = { text: string; requestId: string };
type ConfirmResponse = {
  status: "done" | "failed" | "running";
  result: SidekickActionResult;
  clientEffect?: { openRecharge?: { amountPaise: number } };
};
type WalletOverview = { recharge: RechargeLimits; canRecharge: boolean };

const THREADS_KEY = ["sidekick", "threads"] as const;
const threadKey = (id: string) => ["sidekick", "thread", id] as const;

const TICKET_STATUS: Record<string, string> = {
  open: "Open",
  waiting_merchant: "Waiting for you",
  resolved: "Resolved",
};

/** Current time for card expiry, refreshed every 30 seconds. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function savedThreadId() {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage.getItem(THREAD_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveThreadId(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(THREAD_STORAGE_KEY, id);
    else window.sessionStorage.removeItem(THREAD_STORAGE_KEY);
  } catch {
    // the chat still works; it just does not survive a reload
  }
}

function closePanel() {
  setSidekickOpen(false);
  document.querySelector<HTMLElement>("[data-sidekick-launcher]")?.focus();
}

/**
 * PostBus Sidekick: a non-modal panel docked on the right (full screen on small screens), so the
 * merchant can keep working while it is open. Mounted once in the dashboard shell, so the open
 * conversation survives navigation. Hidden while the Sidekick routes 404 (flag off).
 */
export function SidekickPanel({ enabled }: { enabled: boolean }) {
  const client = useQueryClient();
  const { available, unread } = useSidekickUnread(enabled);
  const open = useSidekickOpen();
  const visible = available && open;
  const page = usePageContext();
  const now = useNow();

  const [view, setView] = useState<"chat" | "threads">("chat");
  const [threadId, setThreadIdState] = useState<string | null>(savedThreadId);
  // The thread on screen, read after an ask resolves so a switch made meanwhile is not undone.
  const currentThread = useRef<string | null>(threadId);
  const setThreadId = (id: string | null) => {
    currentThread.current = id;
    setThreadIdState(id);
    saveThreadId(id);
  };
  const [announcement, setAnnouncement] = useState("");
  const [draft, setDraft] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  // The question behind askError. Sending it again keeps its requestId, so it is never asked twice.
  const [failed, setFailed] = useState<FailedQuestion | null>(null);
  const [teamHint, setTeamHint] = useState(false);
  const [contactingTeam, setContactingTeam] = useState(false);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [decided, setDecided] = useState<Record<string, { status: SidekickCardStatus; result: SidekickActionResult | null }>>({});
  // The last answer, shown from here while the saved thread does not have it (save failed).
  const [localAnswer, setLocalAnswer] = useState<LocalAnswer | null>(null);
  const [recharge, setRecharge] = useState<{ amountPaise: number; limits: RechargeLimits } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const fetchThread = async (id: string) => {
    let data: ThreadDetail;
    try {
      data = await api<ThreadDetail>(`/api/v1/sidekick/threads/${id}`);
    } catch (error) {
      // A saved chat of another user or workspace: start fresh instead of showing an error.
      if (error instanceof ApiError && error.status === 404 && currentThread.current === id) setThreadId(null);
      throw error;
    }
    // Opening a thread marks a PostBus team reply as seen.
    void client.invalidateQueries({ queryKey: SIDEKICK_UNREAD_KEY });
    return data;
  };

  const threads = useQuery({
    queryKey: THREADS_KEY,
    queryFn: () => api<{ threads: ThreadSummary[] }>("/api/v1/sidekick/threads"),
    enabled: visible && view === "threads",
  });
  const thread = useQuery({
    queryKey: threadKey(threadId ?? "none"),
    queryFn: () => fetchThread(threadId as string),
    enabled: visible && Boolean(threadId),
  });
  const messages = withLocalAnswer(threadId ? thread.data?.messages ?? [] : [], localAnswer, threadId);

  // Focus moves in only when the merchant opened the panel, not when it is restored on load.
  useEffect(() => {
    if (visible && consumeSidekickFocusRequest()) input.current?.focus();
  }, [visible]);

  // A new PostBus team reply: refresh the open thread and the list without waiting for focus.
  const lastUnread = useRef(unread);
  useEffect(() => {
    if (unread > lastUnread.current) {
      if (threadId) void client.invalidateQueries({ queryKey: threadKey(threadId) });
      void client.invalidateQueries({ queryKey: THREADS_KEY });
    }
    lastUnread.current = unread;
  }, [unread, threadId, client]);

  function showChat() {
    setView("chat");
    input.current?.focus();
  }

  useEffect(() => {
    if (visible) bottom.current?.scrollIntoView({ block: "end" });
  }, [visible, messages.length, asking]);

  function clearNotices() {
    setAskError(null);
    setFailed(null);
    setTeamHint(false);
  }

  /** Shows a server reply in the chat it belongs to, unless the merchant moved to another chat. */
  async function showReply(startedIn: string | null, reply: { threadId: string; answer: string; actions: AskedAction[] }) {
    setLocalAnswer({ ...reply, createdAt: new Date().toISOString() });
    try {
      await client.fetchQuery({ queryKey: threadKey(reply.threadId), queryFn: () => fetchThread(reply.threadId), staleTime: 0 });
    } catch {
      // the thread query retries once it is shown; the answer stays on screen meanwhile
    }
    if (currentThread.current === startedIn) {
      setThreadId(reply.threadId);
      setAnnouncement(reply.answer);
    }
    void client.invalidateQueries({ queryKey: THREADS_KEY });
  }

  async function ask(question: string) {
    const text = question.trim().slice(0, QUESTION_MAX);
    if (text.length < 2 || asking || contactingTeam) return;
    const requestId = failed && failed.text === text ? failed.requestId : crypto.randomUUID();
    setAsking(text);
    clearNotices();
    setDraft("");
    setView("chat");
    const startedIn = currentThread.current;
    try {
      const data = await sendQuestion({
        body: { question: text, requestId, ...(startedIn ? { threadId: startedIn } : {}), page },
        post: (body: AskBody) => api<AskResponse>("/api/v1/sidekick/ask", { method: "POST", body: JSON.stringify(body) }),
      });
      await showReply(startedIn, {
        threadId: data.threadId,
        answer: data.answer,
        actions: Array.isArray(data.actions) ? data.actions : [],
      });
    } catch (error) {
      setAskError(error instanceof Error ? error.message : "Sidekick could not answer. Try again.");
      setDraft((current) => current || text);
      // Trying again belongs to the chat it was asked in; elsewhere the text goes out as a new question.
      if (currentThread.current === startedIn) setFailed({ text, requestId });
      // The question is saved before the model runs, so an existing thread shows it.
      if (startedIn) void client.invalidateQueries({ queryKey: threadKey(startedIn) });
    } finally {
      setAsking(null);
    }
  }

  /** Opens a ticket card without the AI, from the typed text or else the merchant's last question. */
  async function talkToTeam() {
    if (asking || contactingTeam) return;
    const lastQuestion = [...messages].reverse().find((message) => message.role === "user");
    const summary = (draft.trim() || failed?.text || (lastQuestion?.role === "user" ? lastQuestion.content.text : "") || "").trim();
    clearNotices();
    setView("chat");
    if (summary.length < TEAM_SUMMARY_MIN) {
      setTeamHint(true);
      input.current?.focus();
      return;
    }
    const startedIn = currentThread.current;
    setContactingTeam(true);
    try {
      const data = await api<TicketResponse>("/api/v1/sidekick/tickets", {
        method: "POST",
        body: JSON.stringify({ summary, ...(startedIn ? { threadId: startedIn } : {}), page }),
      });
      setDraft((current) => (current.trim() === summary ? "" : current));
      await showReply(startedIn, { threadId: data.threadId, answer: "", actions: data.actions });
    } catch (error) {
      setAskError(error instanceof Error ? error.message : "Could not prepare the ticket. Try again.");
    } finally {
      setContactingTeam(false);
    }
  }

  async function openRecharge(amountPaise: number) {
    try {
      const overview = await client.fetchQuery({
        queryKey: ["wallet", "overview"],
        queryFn: () => api<WalletOverview>("/api/v1/wallet"),
      });
      setRecharge({ amountPaise, limits: overview.recharge });
    } catch (error) {
      toast.error(error instanceof Error ? `${error.message} Open Wallet to recharge.` : "Open Wallet to recharge.");
    }
  }

  async function decide(actionId: string, verb: "confirm" | "cancel") {
    if (busy[actionId] || decided[actionId]) return;
    setBusy((current) => ({ ...current, [actionId]: true }));
    try {
      if (verb === "confirm") {
        const outcome = await api<ConfirmResponse>(`/api/v1/sidekick/actions/${actionId}/confirm`, { method: "POST" });
        setDecided((current) => ({ ...current, [actionId]: { status: outcome.status, result: outcome.result } }));
        const amount = outcome.clientEffect?.openRecharge?.amountPaise;
        if (typeof amount === "number" && amount > 0) await openRecharge(amount);
        void client.invalidateQueries({ queryKey: ["orders"] });
      } else {
        await api<{ status: "cancelled" }>(`/api/v1/sidekick/actions/${actionId}/cancel`, { method: "POST" });
        setDecided((current) => ({ ...current, [actionId]: { status: "cancelled", result: null } }));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not do that. Try again.");
    } finally {
      setBusy((current) => ({ ...current, [actionId]: false }));
      if (threadId) void client.invalidateQueries({ queryKey: threadKey(threadId) });
    }
  }

  function newChat() {
    setThreadId(null);
    clearNotices();
    showChat();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void ask(draft);
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void ask(draft);
    }
  }

  const suggestions = suggestionsFor(page);
  // On a second try the open chat already shows the saved question.
  const lastMessage = messages.at(-1);
  const askingIsShown = lastMessage?.role === "user" && lastMessage.content.text === asking;
  const showWelcome = view === "chat" && !asking && messages.length === 0 && !(threadId && thread.isLoading);
  const ticket = threadId ? thread.data?.ticket ?? null : null;

  return (
    <>
      {visible ? (
        <aside
          id="postbus-sidekick"
          role="complementary"
          aria-label="PostBus Sidekick"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.defaultPrevented) {
              event.preventDefault();
              closePanel();
            }
          }}
          className="fixed inset-0 z-40 flex flex-col bg-background shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[400px] sm:border-l sm:border-border"
        >
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
            <AiMark size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-ink">Sidekick</p>
            </div>
            {ticket ? (
              <Badge variant="outline" className="shrink-0">
                Ticket {ticket.publicNumber} · {TICKET_STATUS[ticket.status] ?? ticket.status}
              </Badge>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={view === "threads" ? "Back to chat" : "Past chats"}
              aria-pressed={view === "threads"}
              onClick={() => (view === "threads" ? showChat() : setView("threads"))}
            >
              <History />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="New chat" onClick={newChat}>
              <SquarePen />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Close Sidekick" onClick={closePanel}>
              <X />
            </Button>
          </header>

          {view === "threads" ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-semibold text-ink">Past chats</p>
                <Button type="button" size="xs" variant="secondary" onClick={newChat}>
                  <SquarePen /> New chat
                </Button>
              </div>
              {threads.isLoading ? (
                <p className="text-sm text-muted">Loading…</p>
              ) : threads.isError ? (
                <p className="text-sm text-error">Could not load your chats.</p>
              ) : (threads.data?.threads.length ?? 0) === 0 ? (
                <p className="text-sm text-muted">No chats yet.</p>
              ) : (
                <ul className="space-y-1">
                  {threads.data?.threads.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setThreadId(item.id);
                          clearNotices();
                          showChat();
                        }}
                        className={cn(
                          "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-surface-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                          item.id === threadId && "bg-surface-soft"
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className={cn("block truncate text-sm text-ink", item.unread && "font-semibold")}>
                            {item.title || "Untitled chat"}
                          </span>
                          <span className="block text-[11px] text-muted">{formatRelative(item.updatedAt)}</span>
                        </span>
                        {item.unread ? (
                          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" aria-label="New reply from PostBus team" />
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {showWelcome ? (
                <div className="space-y-3">
                  <div className="rounded-xl border border-border bg-surface p-3">
                    <p className="text-sm font-semibold text-ink">Hi, I&apos;m PostBus Sidekick.</p>
                    <p className="mt-1 text-sm text-muted">
                      Ask about orders, bookings, manifests or your wallet. I&apos;ll ask before changing anything.
                    </p>
                  </div>
                  <ul className="space-y-1.5" aria-label="Suggested questions">
                    {suggestions.map((question) => (
                      <li key={question}>
                        <button
                          type="button"
                          onClick={() => void ask(question)}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-left text-sm text-ink hover:bg-surface-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        >
                          {question}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {threadId && thread.isLoading ? <p className="text-sm text-muted">Loading…</p> : null}
              {threadId && thread.isError ? <p className="text-sm text-error">Could not load this chat.</p> : null}
              <MessageList
                messages={messages}
                now={now}
                busy={busy}
                decided={decided}
                onConfirm={(id) => void decide(id, "confirm")}
                onCancel={(id) => void decide(id, "cancel")}
              />
              {asking ? (
                <div className="mt-4 space-y-4">
                  {askingIsShown ? null : (
                    <div className="flex justify-end">
                      <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-brand px-3 py-2 text-sm text-white">
                        {asking}
                      </p>
                    </div>
                  )}
                  <p className="flex items-center gap-2 text-sm text-muted" aria-hidden>
                    <Loader2 className="size-4 animate-spin" /> Thinking…
                  </p>
                </div>
              ) : null}
              {askError ? (
                <div role="alert" className="mt-3 space-y-2 rounded-lg border border-red-200 bg-red-50/60 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/20 dark:text-red-300">
                  <p>{askError}</p>
                  {failed ? (
                    <Button type="button" size="xs" variant="secondary" onClick={() => void ask(failed.text)}>
                      Try again
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <p className="sr-only" role="status" aria-live="polite">
                {asking ? "Thinking…" : announcement}
              </p>
              <div ref={bottom} />
            </div>
          )}

          <form onSubmit={onSubmit} className="shrink-0 space-y-2 border-t border-border p-3">
            <div className="relative">
              <Textarea
                ref={input}
                value={draft}
                onChange={(event) => setDraft(event.target.value.slice(0, QUESTION_MAX))}
                onKeyDown={onInputKeyDown}
                maxLength={QUESTION_MAX}
                rows={2}
                placeholder="Ask Sidekick…"
                aria-label="Ask Sidekick"
                className="min-h-[64px] resize-none pr-12"
              />
              <Button
                type="submit"
                size="icon-xs"
                aria-label="Send"
                disabled={Boolean(asking) || contactingTeam || draft.trim().length < 2}
                className="absolute bottom-2 right-2"
              >
                {asking ? <Loader2 className="animate-spin" /> : <ArrowUp />}
              </Button>
            </div>
            {teamHint ? (
              <p role="status" className="text-xs text-muted">
                {TEAM_HINT}
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={Boolean(asking) || contactingTeam}
                onClick={() => void talkToTeam()}
              >
                {contactingTeam ? <Loader2 className="animate-spin" /> : <Headset />} Talk to PostBus team
              </Button>
            </div>
          </form>
        </aside>
      ) : null}
      {recharge ? (
        <RechargeDialog
          key={recharge.amountPaise}
          open
          onOpenChange={(next) => {
            if (!next) setRecharge(null);
          }}
          limits={recharge.limits}
          initialAmountPaise={recharge.amountPaise}
        />
      ) : null}
    </>
  );
}
