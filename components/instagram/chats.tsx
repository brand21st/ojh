"use client";

import { useState } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { MessageCircle } from "lucide-react";
import { ChatThread } from "@/components/instagram/chat-thread";
import { CHATS_REFRESH_MS, LoadError, customerName, type InstagramConnection } from "@/components/instagram/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelative } from "@/lib/format";
import { api, toSearchParams } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { ChatFilter, ChatList, ChatListItem } from "@/modules/instagram/dashboard";

const FILTERS: Array<{ value: ChatFilter; label: string; empty: string }> = [
  { value: "all", label: "All", empty: "No chats yet. When a customer messages your Instagram account, the chat appears here." },
  { value: "needs_you", label: "Needs you", empty: "No customer needs you right now." },
  { value: "waiting", label: "Waiting for reply", empty: "Every customer has an answer." },
];

const MEDIA: Record<string, string> = { photo: "Photo", voice: "Voice note", story_mention: "Mentioned you in their story", other: "Attachment" };

function previewText({ preview }: ChatListItem) {
  if (!preview) return "Message removed";
  const text = preview.text ?? (preview.media ? (MEDIA[preview.media] ?? MEDIA.other) : "Product cards");
  return preview.sender === "customer" ? text : `${{ ai: "AI", rule: "Rule", seller: "You" }[preview.sender]}: ${text}`;
}

function ChatRow({ chat, open, onOpen }: { chat: ChatListItem; open: boolean; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={open ? "true" : undefined}
        className={cn(
          "flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-surface-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand",
          open && "bg-surface-soft"
        )}
      >
        <span className="flex w-full items-baseline justify-between gap-3">
          <span className="truncate text-sm font-medium text-ink">{customerName(chat)}</span>
          <span className="shrink-0 text-xs text-muted">{formatRelative(chat.lastMessageAt)}</span>
        </span>
        <span className="w-full truncate text-sm text-muted">{previewText(chat)}</span>
        {chat.aiState !== "on" || chat.waiting ? (
          <span className="flex flex-wrap gap-1.5 pt-0.5">
            {chat.aiState === "needs_you" ? <Badge variant="error">Needs you</Badge> : null}
            {chat.waiting ? <Badge variant="warning">Waiting for reply</Badge> : null}
            {chat.aiState === "paused" ? <Badge>AI paused</Badge> : null}
          </span>
        ) : null}
      </button>
    </li>
  );
}

export function Chats({
  connection,
  chatId,
  onOpen,
}: {
  connection: InstagramConnection;
  chatId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const [filter, setFilter] = useState<ChatFilter>("all");
  const list = useInfiniteQuery({
    queryKey: ["instagram", "chats", filter],
    queryFn: ({ pageParam }) => api<ChatList>(`/api/v1/instagram/chats?${toSearchParams({ filter, before: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    // React Query stops this while the page is hidden.
    refetchInterval: CHATS_REFRESH_MS,
    placeholderData: keepPreviousData,
  });
  // A chat that moved up while the pages loaded can be in two of them.
  const chats = [...new Map((list.data?.pages ?? []).flatMap((page) => page.items).map((chat) => [chat.id, chat])).values()];
  const current = FILTERS.find(({ value }) => value === filter)!;

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] overflow-hidden lg:h-[calc(100svh-19rem)] lg:min-h-[30rem] lg:grid-cols-[20rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
      <div className={cn("flex min-h-0 min-w-0 flex-col lg:border-r lg:border-border", chatId && "max-lg:hidden")}>
        <div role="group" aria-label="Show chats" className="flex gap-1.5 overflow-x-auto border-b border-border p-3">
          {FILTERS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                "min-h-11 shrink-0 rounded-lg border border-border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand lg:min-h-8 lg:px-2",
                filter === value ? "border-transparent bg-ink text-background" : "text-muted hover:bg-surface-soft hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative min-h-0 flex-1 overflow-y-auto">
          {list.isPending ? (
            <div aria-busy="true" className="space-y-3 p-4">
              <span className="sr-only" role="status">Loading chats</span>
              {[1, 2, 3, 4].map((key) => (
                <Skeleton key={key} className="h-14" />
              ))}
            </div>
          ) : list.isError && !chats.length ? (
            <LoadError what="Your chats" onRetry={() => void list.refetch()} />
          ) : chats.length === 0 ? (
            <p className="p-6 text-sm text-muted">{current.empty}</p>
          ) : (
            <>
              <ul aria-label="Chats" className="divide-y divide-border">
                {chats.map((chat) => (
                  <ChatRow key={chat.id} chat={chat} open={chat.id === chatId} onOpen={() => onOpen(chat.id)} />
                ))}
              </ul>
              {list.hasNextPage ? (
                <div className="p-3">
                  <Button variant="secondary" className="w-full" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                    {list.isFetchingNextPage ? "Loading" : "Show more chats"}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
      <div className={cn("min-h-0 min-w-0", !chatId && "hidden lg:block")}>
        {chatId ? (
          <ChatThread key={chatId} chatId={chatId} connection={connection} onBack={() => onOpen(null)} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted">
            <MessageCircle aria-hidden className="size-6" />
            <p>Choose a chat to read and answer it.</p>
          </div>
        )}
      </div>
    </Card>
  );
}
