"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Copy, ExternalLink, Loader2, Lock, Send } from "lucide-react";
import { toast } from "sonner";
import { CHATS_POLL, CHATS_REFRESH_MS, LoadError, NotRefreshing, ProductCards, customerName, putInCache, type InstagramConnection } from "@/components/instagram/shared";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { formatDate } from "@/lib/format";
import { ApiError, api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { ChatDetail, ChatMessageView } from "@/modules/instagram/dashboard";
import type { AiState, SendStatus } from "@/modules/instagram/types";

const MAX_BYTES = 1000;
const encoder = new TextEncoder();

const SENDER = { ai: "AI", rule: "Campaign", story: "Story", seller: "Seller" };
const MEDIA: Record<string, string> = {
  photo: "Sent a photo. Open it in the Instagram app.",
  voice: "Sent a voice note. Play it in the Instagram app.",
  story_mention: "Mentioned you in their story.",
  other: "Sent something PostBus cannot show. Open it in the Instagram app.",
};
const STATUS: Partial<Record<SendStatus, string>> = {
  sending: "Sending",
  failed: "Not sent",
  unknown: "May not have arrived. Check in Instagram",
};

function Message({ message }: { message: ChatMessageView }) {
  const { sender, text, media, mentionUrl, cards, status } = message;
  const mine = sender !== "customer";
  const empty = !text && !media && !cards?.length;
  return (
    <li className={cn("flex max-w-[85%] flex-col gap-1", mine ? "items-end self-end" : "items-start self-start")}>
      {cards?.length ? <ProductCards cards={cards} /> : null}
      {text || media || empty ? (
        <p
          dir="auto"
          className={cn(
            "max-w-full whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm [overflow-wrap:anywhere]",
            status === "failed" ? "border border-dashed border-error text-foreground" : sender === "seller" ? "bg-brand text-white" : mine ? "bg-rose-50 text-foreground dark:bg-brand/15" : "bg-surface-soft text-foreground",
            !text && (sender === "seller" ? "italic" : "italic text-muted")
          )}
        >
          {text ?? (media ? (mine ? "Sent something from the Instagram app." : (MEDIA[media] ?? MEDIA.other)) : "This message was removed.")}
        </p>
      ) : null}
      {mentionUrl ? (
        <p className="px-1 text-xs text-muted">
          <a href={mentionUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-brand underline underline-offset-4 max-sm:min-h-11 dark:text-red-400">
            View story
            <ExternalLink aria-hidden className="size-3.5" />
            <span className="sr-only">(opens a new tab)</span>
          </a>{" "}
          This link stops working when the story ends.
        </p>
      ) : null}
      <p className={cn("flex flex-wrap items-center gap-x-1.5 px-1 text-xs text-muted", mine && "justify-end")}>
        {mine ? <span className="font-medium text-foreground">{SENDER[sender]}</span> : <span className="sr-only">Customer</span>}
        <time dateTime={message.createdAt}>{formatDate(message.createdAt, true)}</time>
        {STATUS[status] ? <span className={cn("font-medium", status !== "sending" && "text-error dark:text-red-400")}>{STATUS[status]}</span> : null}
      </p>
    </li>
  );
}

const AI_TEXT: Record<AiState, { label: string; text: string }> = {
  on: { label: "AI is answering", text: "When you reply, the AI pauses in this chat." },
  paused: { label: "AI paused", text: "It starts again when you turn it on, or 24 hours after you paused it or last wrote here, whichever is later." },
  needs_you: { label: "Needs you", text: "The AI stays quiet here until you turn it on again." },
};

/** Why the AI answers nobody in this shop now, or null. */
function shopPause({ pauseReason }: InstagramConnection, { storeProblem, billing }: InstagramView) {
  if (pauseReason === "plan") return "Your PostBus plan has ended.";
  if (pauseReason === "credits") {
    return billing === "wallet" ? "Your wallet balance is used up." : billing === "credits" ? "Your AI credits are used up." : "Your AI balance is used up.";
  }
  if (pauseReason === "daily_cap") return "Today's limit of 1,000 AI replies is reached.";
  if (storeProblem === "unpublished") return "Your Mini Store is not published.";
  if (storeProblem === "no_products") return "Your Mini Store has no visible products.";
  return null;
}

function AiBar({ chat, view, connection }: { chat: ChatDetail; view: InstagramView; connection: InstagramConnection }) {
  const { aiOn } = connection;
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (aiState: "on" | "paused") =>
      api<{ aiState: AiState }>(`/api/v1/instagram/chats/${chat.id}`, { method: "PATCH", body: JSON.stringify({ aiState }) }),
    onSuccess: async ({ aiState }) => {
      await putInCache<ChatDetail>(queryClient, ["instagram", "chat", chat.id], (now) => now && { ...now, aiState });
      void queryClient.invalidateQueries({ queryKey: CHATS_POLL });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const needsYou = chat.aiState === "needs_you";
  const paused = shopPause(connection, view);
  const { label, text } = needsYou
    ? AI_TEXT.needs_you
    : !aiOn
      ? { label: "AI is off", text: "AI replies are off for your whole shop." }
      : paused
        ? { label: "AI paused for your shop", text: `${paused} Answer your customers yourself until this is fixed.` }
        : chat.aiState === "on" && !chat.windowOpen
          ? { label: "AI is on", text: "It answers when the customer writes again." }
          : AI_TEXT[chat.aiState];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
      <Badge variant={needsYou ? "error" : !aiOn ? "default" : paused ? "warning" : chat.aiState === "on" && chat.windowOpen ? "success" : "default"}>{label}</Badge>
      <p className="min-w-40 flex-1 text-xs text-muted">{text}</p>
      {aiOn || needsYou ? (
        <Button
          variant="secondary"
          size="sm"
          className="max-sm:h-11"
          disabled={change.isPending}
          onClick={() => change.mutate(chat.aiState === "on" ? "paused" : "on")}
        >
          {chat.aiState === "on" ? "Pause AI" : "Turn AI on"}
        </Button>
      ) : null}
    </div>
  );
}

/** The same for two tabs that show the same chat, so pressing Send in both sends once. */
async function requestIdFor(chat: ChatDetail, text: string) {
  const last = chat.messages.findLast((message) => message.sender !== "customer")?.id ?? "first";
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${chat.id}\n${last}\n${text}`));
  return Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Stays mounted while replying is locked, so that nothing typed is lost. */
function Composer({ chat, locked }: { chat: ChatDetail; locked: string | null }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  /** `text` null: the answer got lost, so the message may have arrived. */
  const [problem, setProblem] = useState<{ words: string; text: string | null } | null>(null);
  /**
   * By their words, the messages that are not known to be sent. The same words again are then the same request,
   * also when something else was typed in between. `after` is the last message before it.
   */
  const requests = useRef(new Map<string, { id: Promise<string>; after: string | undefined }>());
  /** A second press can come before the button shows as busy. */
  const busy = useRef(false);
  /** The answer got lost but the message is in the chat: done, so there is nothing left to press Send for. */
  const checkArrived = useCallback((messages: ChatMessageView[]) => {
    for (const [words, { after }] of requests.current) {
      const newer = messages.slice(messages.findIndex(({ id }) => id === after) + 1);
      if (!newer.some(({ sender, text, status }) => sender === "seller" && text === words && status !== "failed")) continue;
      requests.current.delete(words);
      setText((now) => (now.trim() === words ? "" : now));
      setProblem((now) => (now?.words === words ? null : now));
    }
  }, []);
  useEffect(() => {
    if (!busy.current) checkArrived(chat.messages);
  }, [chat.messages, checkArrived]);
  const send = useMutation({
    mutationFn: async (words: string) => {
      const request = requests.current.get(words) ?? { id: requestIdFor(chat, words), after: chat.messages.at(-1)?.id };
      requests.current.set(words, request);
      const requestId = await request.id;
      return api<{ status: SendStatus }>(`/api/v1/instagram/chats/${chat.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: words, requestId }),
      });
    },
    onSuccess: ({ status }, words) => {
      if (status === "failed") {
        setProblem({ words, text: "Instagram did not accept this message, so it was not sent. Try again, or reply in the Instagram app." });
        return;
      }
      // An unclear result is not offered again. The message in the chat says what to do.
      requests.current.delete(words);
      setText((now) => (now.trim() === words ? "" : now));
    },
    onError: (error: Error, words) => setProblem({ words, text: error instanceof ApiError && error.status < 500 ? error.message : null }),
    // Busy until the chat shows the message, so the next one gets its own request, also with the same words.
    onSettled: async () => {
      void queryClient.invalidateQueries({ queryKey: CHATS_POLL });
      await queryClient.invalidateQueries({ queryKey: ["instagram", "chat", chat.id] });
      busy.current = false;
      checkArrived(queryClient.getQueryData<ChatDetail>(["instagram", "chat", chat.id])?.messages ?? []);
    },
  });
  const words = text.trim();
  const bytes = encoder.encode(words).length;
  const tooLong = bytes > MAX_BYTES;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!words || tooLong || busy.current) return;
    busy.current = true;
    setProblem(null);
    send.mutate(words);
  };
  const same = problem?.words === words;
  const warning = !problem
    ? null
    : problem.text !== null
      ? same && problem.text
      : same
        ? "We got no answer, so this may have been sent. Pressing Send again will not send it twice."
        : "We got no answer, so your earlier reply may have arrived. Check the chat before you send another.";
  if (locked) return <Locked reason={locked} draft={text} />;
  return (
    <form onSubmit={submit} className="space-y-2 border-t border-border p-3">
      {warning ? <p role="alert" className="text-sm text-error dark:text-red-400">{warning}</p> : null}
      <div className="flex items-end gap-2">
        <Textarea
          dir="auto"
          aria-label="Your reply"
          aria-describedby="instagram-reply-help"
          rows={2}
          value={text}
          placeholder="Write a reply"
          className="max-h-40 min-h-11 py-2.5"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit();
          }}
        />
        <Button type="submit" disabled={!words || tooLong || send.isPending}>
          {send.isPending ? <Loader2 aria-hidden className="animate-spin" /> : <Send aria-hidden />}
          Send
        </Button>
      </div>
      <p id="instagram-reply-help" className={cn("text-xs", tooLong ? "text-error dark:text-red-400" : "text-muted")}>
        {tooLong
          ? "This is too long for one Instagram message. Make it shorter, or send it in two parts."
          : bytes > MAX_BYTES * 0.8
            ? `${Math.floor((bytes / MAX_BYTES) * 100)}% of Instagram's length limit used.`
            : <span className="max-lg:hidden">Press Ctrl and Enter to send.</span>}
      </p>
    </form>
  );
}

function Locked({ reason, draft }: { reason: string; draft: string }) {
  return (
    <div className="space-y-3 border-t border-border bg-surface-soft p-4 text-sm">
      {draft.trim() ? (
        <div className="flex items-end gap-2">
          <Textarea dir="auto" aria-label="Your reply so far" rows={2} readOnly value={draft} className="max-h-40 min-h-11 py-2.5" />
          <Button
            variant="secondary"
            onClick={() =>
              void navigator.clipboard.writeText(draft).then(
                () => toast.success("Reply copied."),
                () => toast.error("Could not copy. Select the text and copy it.")
              )
            }
          >
            <Copy aria-hidden />
            Copy
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
        <Lock aria-hidden className="size-4 shrink-0 text-muted max-sm:hidden" />
        <p className="min-w-0 flex-1">{reason}</p>
        <a
          href="https://www.instagram.com/direct/inbox/"
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ variant: "secondary", size: "sm", className: "max-sm:h-11" })}
        >
          Open Instagram
          <ExternalLink aria-hidden />
          <span className="sr-only">(opens a new tab)</span>
        </a>
      </div>
    </div>
  );
}

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

export function ChatThread({
  chatId,
  view,
  connection,
  canManage,
  onBack,
}: {
  chatId: string;
  view: InstagramView;
  connection: InstagramConnection;
  canManage: boolean;
  onBack: () => void;
}) {
  const query = useQuery({
    queryKey: ["instagram", "chat", chatId],
    queryFn: () => api<ChatDetail>(`/api/v1/instagram/chats/${encodeURIComponent(chatId)}`),
    refetchInterval: ({ state }) => (isGone(state.error) ? false : CHATS_REFRESH_MS),
    retry: (count, error) => !isGone(error) && count < 2,
  });
  const chat = query.data;
  const box = useRef<HTMLDivElement>(null);
  /** Someone reading older messages is not moved. */
  const atEnd = useRef(true);
  const newest = chat?.messages.at(-1)?.id;
  useEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [newest]);
  const thread = useRef<HTMLElement>(null);
  const loaded = chat !== undefined;
  useEffect(() => {
    if (!loaded) return;
    // The pressed row is gone on a phone. Start at the chat, not at the page header above it.
    thread.current?.focus({ preventScroll: true });
    if (window.matchMedia("(max-width: 1023px)").matches) thread.current?.scrollIntoView();
  }, [loaded]);

  const back = (
    <Button variant="ghost" size="icon" className="size-11 shrink-0 lg:hidden" aria-label="Back to all chats" onClick={onBack}>
      <ArrowLeft aria-hidden />
    </Button>
  );
  const missing = isGone(query.error);
  if (!chat || missing) {
    return (
      <div className="p-3">
        {back}
        {missing ? (
          <p role="alert" className="p-6 text-sm text-muted">This chat is no longer here. Chats are deleted after 180 days without a message.</p>
        ) : query.isError ? (
          <LoadError what="This chat" onRetry={() => void query.refetch()} />
        ) : (
          <div aria-busy="true" className="space-y-4 p-3">
            <span className="sr-only" role="status">Loading chat</span>
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-16 w-2/3" />
            <Skeleton className="ml-auto h-16 w-2/3" />
          </div>
        )}
      </div>
    );
  }

  const locked = !chat.current
    ? "This chat belongs to an Instagram account that is no longer connected here. Reply in the Instagram app."
    : connection.status !== "CONNECTED"
      ? `Instagram is not connected, so you cannot reply here. ${canManage ? "Reconnect it" : "Ask an owner or admin to reconnect it"}, or reply in the Instagram app.`
      : !chat.windowOpen
        ? "Instagram lets PostBus reply for 24 hours after the customer's last message. That time is over, so reply in the Instagram app."
        : null;

  return (
    <section
      ref={thread}
      tabIndex={-1}
      // Not aria-label: error reports describe a clicked element and its parents by it, and would carry the name.
      aria-labelledby="instagram-chat-name"
      className="flex scroll-mt-20 outline-none h-[calc(100svh-9rem)] min-h-[26rem] flex-col lg:h-full lg:min-h-0"
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2 lg:px-4 lg:py-3">
        {back}
        <div className="min-w-0">
          <h2 id="instagram-chat-name" className="truncate text-sm font-semibold text-ink">{customerName(chat)}</h2>
          {chat.name && chat.username ? <p className="truncate text-xs text-muted">@{chat.username}</p> : null}
        </div>
      </header>
      {connection.status === "CONNECTED" && chat.current ? <AiBar chat={chat} view={view} connection={connection} /> : null}
      {query.isError ? <NotRefreshing what="This chat" /> : null}
      <div
        ref={box}
        role="log"
        aria-label="Messages"
        tabIndex={0}
        onScroll={({ currentTarget: el }) => {
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="relative min-h-0 flex-1 overflow-y-auto p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
      >
        {chat.hasOlder ? <p className="pb-4 text-center text-xs text-muted">Older messages are in the Instagram app.</p> : null}
        <ol className="flex flex-col gap-3">
          {chat.messages.map((message) => (
            <Message key={message.id} message={message} />
          ))}
        </ol>
      </div>
      <Composer chat={chat} locked={locked} />
    </section>
  );
}
