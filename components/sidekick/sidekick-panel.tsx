"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Headset, History, Loader2, PanelBottom, PanelRight, SquarePen, X } from "lucide-react";
import { toast } from "sonner";
import { RechargeDialog } from "@/components/wallet/recharge-dialog";
import { AiMark } from "@/components/ui/ai-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SidekickActionResult, SidekickCardStatus } from "@/components/sidekick/action-card";
import { sendQuestion, type AskBody, type AskResponse } from "@/components/sidekick/ask-client";
import { withLocalAnswer, type AskedAction, type LocalAnswer } from "@/components/sidekick/local-answer";
import { MessageList, type SidekickMessage } from "@/components/sidekick/message-list";
import { SidekickBar, ThinkingWave, type SidekickBarState } from "@/components/sidekick/sidekick-bar";
import { setSidekickLayout, useSidekickLayout } from "@/components/sidekick/sidekick-layout";
import {
  SIDEKICK_UNREAD_KEY,
  closeSidekick,
  consumeSidekickFocusRequest,
  setSidekickOpen,
  useSidekickOpen,
  useSidekickUnread,
} from "@/components/sidekick/sidekick-launcher";
import { useDragToMove } from "@/components/sidekick/use-drag-to-move";
import { suggestionsFor } from "@/components/sidekick/suggestions";
import { usePageContext } from "@/components/sidekick/use-page-context";
import { ApiError, api } from "@/lib/hooks/use-api";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { RechargeLimits } from "@/modules/wallet/recharge-quote";

const TEAM_HINT = "Type your problem here, then tap Talk to PostBus team.";
const TEAM_SUMMARY_MIN = 10;
/** The open chat, kept per browser tab so a reload returns to it. */
const BAR_HIDDEN_KEY = "postbus.sidekick.bar-hidden";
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

function barWasHidden() {
  try {
    return typeof window !== "undefined" && window.sessionStorage.getItem(BAR_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberBarHidden(hidden: boolean) {
  try {
    if (hidden) window.sessionStorage.setItem(BAR_HIDDEN_KEY, "1");
    else window.sessionStorage.removeItem(BAR_HIDDEN_KEY);
  } catch {
    // the bar simply returns after a reload
  }
}

function closePanel() {
  closeSidekick();
  document.querySelector<HTMLElement>("[data-sidekick-launcher]")?.focus();
}

/**
 * PostBus Sidekick: a small bar at the bottom of the page that opens into a floating, non-modal
 * panel (full screen on phones), so the merchant can keep working while it is open. Mounted once in the dashboard shell, so the open
 * conversation survives navigation. Hidden while the Sidekick routes 404 (flag off).
 */
export function SidekickPanel({ enabled }: { enabled: boolean }) {
  const client = useQueryClient();
  const { available, unread } = useSidekickUnread(enabled);
  const open = useSidekickOpen();
  const visible = available && open;
  const layout = useSidekickLayout();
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
  // Put away with its close button; opening Sidekick again brings the bar back.
  const [barHidden, setBarHidden] = useState(barWasHidden);
  const { ref: panel, style: place, handle, moved, reset, onKeyDown: onGripKeyDown } = useDragToMove<HTMLElement>("panel", { ignore: "button:not([data-sidekick-grip]), a", refit: `${visible} ${layout}` });
  const [announcement, setAnnouncement] = useState("");
  const [draft, setDraft] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  // How the last question ended while the panel was closed; the bar shows it until the panel opens.
  const [unseen, setUnseen] = useState<"ready" | "failed" | null>(null);
  const visibleRef = useRef(visible);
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

  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);
  if (visible && unseen) setUnseen(null);
  if (visible && barHidden) setBarHidden(false);
  useEffect(() => {
    rememberBarHidden(barHidden);
  }, [barHidden]);

  function hideBar() {
    setBarHidden(true);
    toast("Sidekick bar hidden", {
      description: "Open Sidekick from the top of the page, or press Ctrl + /.",
      action: { label: "Undo", onClick: () => setBarHidden(false) },
    });
  }

  useEffect(() => {
    if (!available) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || !(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
      event.preventDefault();
      if (visibleRef.current) closePanel();
      else setSidekickOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [available]);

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

  // Straight to the newest message on opening, then a smooth scroll for each new one.
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible) bottom.current?.scrollIntoView({ block: "end", behavior: wasVisible.current ? "smooth" : "instant" });
    wasVisible.current = visible && messages.length > 0;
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
      if (!visibleRef.current) setUnseen("ready");
    } catch (error) {
      setAskError(error instanceof Error ? error.message : "Sidekick could not answer. Try again.");
      if (!visibleRef.current) setUnseen("failed");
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
  const moveLabel = layout === "side" ? "Move to center" : "Move to side";
  const barState: SidekickBarState = asking ? "thinking" : unseen ?? "idle";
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
          ref={panel}
          style={place}
          data-layout={layout}
          data-moved={moved || undefined}
          className={cn(
            "sidekick-panel sidekick-panel-in sidekick-move fixed inset-0 z-40 flex flex-col max-md:translate-none! md:overflow-hidden md:rounded-[28px]",
            layout === "side"
              ? cn("md:left-auto md:right-4 md:top-4 md:w-[460px]", moved ? "md:bottom-auto md:h-[min(720px,calc(100dvh-6rem))]" : "md:bottom-4")
              : "md:inset-x-0 md:bottom-5 md:top-auto md:mx-auto md:h-[min(780px,calc(100dvh-6rem))] md:w-[min(780px,calc(100vw-3rem))]"
          )}
        >
          <header
            {...handle}
            onDoubleClick={(event) => {
              if (!(event.target as Element).closest("button:not([data-sidekick-grip]), a")) reset();
            }}
            className="sidekick-grab relative flex h-16 shrink-0 select-none items-center gap-1 px-4 md:px-5"
          >
            <button
              type="button"
              data-sidekick-grip
              aria-label="Move Sidekick"
              title="Drag to move, or use the arrow keys. Double-click to put it back."
              onKeyDown={onGripKeyDown}
              className="group/grip absolute left-1/2 top-0 hidden h-5 w-20 -translate-x-1/2 cursor-[inherit] touch-none items-center justify-center rounded-full outline-none! md:flex"
            >
              <span className="h-1 w-9 rounded-full bg-ink/15 transition-[width,background-color] duration-200 group-hover/grip:w-12 group-hover/grip:bg-violet-400 group-focus-visible/grip:w-12 group-focus-visible/grip:bg-violet-500 dark:bg-white/20" />
            </button>
            <AiMark size="sm" className="mr-1.5 size-6 rounded-full" />
            <p className="mr-auto shrink-0 pr-2 text-[15px] font-semibold text-ink">
              {view === "threads" ? "Past chats" : "Sidekick"}
            </p>
            {ticket && view === "chat" ? (
              <Badge variant="outline" title="Your ticket with the PostBus team" className="mr-1 min-w-0 shrink">
                <span className="truncate">
                  <span className="max-md:hidden">{ticket.publicNumber}: </span>
                  {TICKET_STATUS[ticket.status] ?? ticket.status}
                </span>
              </Badge>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={view === "threads" ? "Back to chat" : "Past chats"}
              aria-label={view === "threads" ? "Back to chat" : "Past chats"}
              aria-pressed={view === "threads"}
              onClick={() => (view === "threads" ? showChat() : setView("threads"))}
            >
              <History />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" title="New chat" aria-label="New chat" onClick={newChat}>
              <SquarePen />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="hidden md:inline-flex"
              title={moveLabel}
              aria-label={moveLabel}
              onClick={() => setSidekickLayout(layout === "side" ? "center" : "side")}
            >
              {layout === "side" ? <PanelBottom /> : <PanelRight />}
            </Button>
            <button
              type="button"
              title="Close (Esc)"
              aria-label="Close Sidekick"
              onClick={closePanel}
              className="group/close -mr-2 flex size-10 shrink-0 items-center justify-center rounded-full outline-none! md:size-9"
            >
              <span className="flex size-6 items-center justify-center rounded-full bg-ink/[0.07] text-ink/70 transition-[background-color,color,rotate,scale] duration-200 group-hover/close:rotate-90 group-hover/close:bg-rose-500 group-hover/close:text-white group-active/close:scale-90 group-focus-visible/close:ring-2 group-focus-visible/close:ring-violet-400 dark:bg-white/10">
                <X className="size-3.5" strokeWidth={2.5} aria-hidden />
              </span>
            </button>
          </header>

          {view === "threads" ? (
            <div className="sidekick-view min-h-0 flex-1 overflow-y-auto px-3 pb-3 md:px-4">
              {threads.isLoading ? (
                <p className="px-3 text-sm text-muted">Loading…</p>
              ) : threads.isError ? (
                <p className="px-3 text-sm text-error">Could not load your chats.</p>
              ) : (threads.data?.threads.length ?? 0) === 0 ? (
                <p className="px-3 text-sm text-muted">No chats yet.</p>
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
                          "flex w-full items-start gap-2 rounded-2xl px-3 py-3 text-left transition-colors duration-150 hover:bg-violet-500/[0.07] outline-none! focus-visible:ring-2 focus-visible:ring-violet-400",
                          item.id === threadId && "bg-violet-500/10"
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className={cn("block truncate text-[15px] text-ink", item.unread && "font-semibold")}>
                            {item.title || "Untitled chat"}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted">{formatRelative(item.updatedAt)}</span>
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
            <div className="sidekick-view flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-6 pt-2 md:px-7">
              {showWelcome ? (
                <div className="mt-auto">
                  <p className="text-balance text-[26px] font-semibold leading-tight tracking-tight text-ink">What do you need help with?</p>
                  <p className="mt-2 max-w-[52ch] text-[15px] leading-relaxed text-muted">
                    Ask about orders, bookings, manifests or your wallet. Sidekick asks before changing anything.
                  </p>
                  <ul className={cn("mt-6 grid gap-2", layout === "center" && "md:grid-cols-3")} aria-label="Suggested questions">
                    {suggestions.map((question, index) => (
                      <li key={question} className="sidekick-rise" style={{ animationDelay: `${60 + index * 45}ms` }}>
                        <button
                          type="button"
                          onClick={() => void ask(question)}
                          className="h-full w-full rounded-2xl border border-violet-500/15 bg-violet-500/[0.05] px-4 py-3 text-left text-[15px] leading-snug text-ink transition-[background-color,border-color,translate,scale] duration-200 ease-out hover:-translate-y-0.5 hover:border-violet-500/35 hover:bg-violet-500/10 active:translate-y-0 active:scale-[0.98] outline-none! focus-visible:ring-2 focus-visible:ring-violet-400"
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
                <div className={cn("space-y-6", messages.length > 0 && "mt-6")}>
                  {askingIsShown ? null : (
                    <div className="sidekick-rise flex justify-end">
                      <p className="sidekick-bubble max-w-[85%] whitespace-pre-wrap break-words rounded-3xl rounded-br-lg px-4 py-2.5 text-[15px] leading-relaxed">
                        {asking}
                      </p>
                    </div>
                  )}
                  <p className="sidekick-rise flex items-center gap-3 text-[15px] text-muted" aria-hidden>
                    <ThinkingWave className="text-violet-500" /> Thinking…
                  </p>
                </div>
              ) : null}
              {askError ? (
                <div role="alert" className="mt-5 space-y-2 rounded-2xl border border-red-200 bg-red-50/60 px-4 py-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/20 dark:text-red-300">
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
              <div ref={bottom} className="scroll-mb-6" />
            </div>
          )}

          <form onSubmit={onSubmit} className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-4 md:pb-4">
            {teamHint ? (
              <p role="status" className="px-3 pb-2 text-sm text-muted">
                {TEAM_HINT}
              </p>
            ) : null}
            <div
              className="sidekick-composer rounded-[26px] p-2 transition-[border-color,box-shadow] duration-200"
              onClick={(event) => {
                if (event.target === event.currentTarget) input.current?.focus();
              }}
            >
              <textarea
                ref={input}
                value={draft}
                onChange={(event) => setDraft(event.target.value.slice(0, QUESTION_MAX))}
                onKeyDown={onInputKeyDown}
                maxLength={QUESTION_MAX}
                rows={1}
                placeholder="Ask about an order, a booking or your wallet"
                aria-label="Ask Sidekick"
                className="field-sizing-content block max-h-40 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-base leading-relaxed text-ink placeholder:text-muted outline-none! md:text-[15px]"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={Boolean(asking) || contactingTeam}
                  onClick={() => void talkToTeam()}
                  className="inline-flex h-9 items-center gap-2 rounded-full px-3 text-[13px] font-medium text-muted transition-colors duration-150 hover:bg-violet-500/10 hover:text-ink outline-none! focus-visible:ring-2 focus-visible:ring-violet-400 disabled:opacity-50"
                >
                  {contactingTeam ? <Loader2 className="size-4 animate-spin" /> : <Headset className="size-4" />} Talk to PostBus team
                </button>
                <button
                  type="submit"
                  aria-label="Send"
                  disabled={Boolean(asking) || contactingTeam || draft.trim().length < 2}
                  className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-violet-600 text-white shadow-[0_6px_16px_-6px_rgb(124_58_237/0.7)] transition-[background-color,color,box-shadow,scale] duration-200 ease-out hover:scale-105 hover:bg-violet-700 active:scale-95 outline-none! focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:scale-90 disabled:bg-ink/[0.07] disabled:text-muted disabled:shadow-none dark:disabled:bg-white/10"
                >
                  {asking ? <Loader2 className="size-5 animate-spin" /> : <ArrowUp className="size-5" />}
                </button>
              </div>
            </div>
          </form>
        </aside>
      ) : available && !(barHidden && barState === "idle" && unread === 0) ? (
        <SidekickBar state={barState} unread={unread} onOpen={() => setSidekickOpen(true)} onHide={hideBar} />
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
