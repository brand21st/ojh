"use client";

import { useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { MessageCircle } from "lucide-react";
import { ChatThread } from "@/components/instagram/chat-thread";
import { CHATS_POLL, CHATS_REFRESH_MS, LoadError, NotRefreshing, customerName, type InstagramConnection } from "@/components/instagram/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { InstagramView } from "@/lib/api/v1/instagram";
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
  return preview.sender === "customer" ? text : `${{ ai: "AI", rule: "Campaign", story: "Story", seller: "You" }[preview.sender]}: ${text}`;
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
          <span dir="auto" className="truncate text-sm font-medium text-ink">{customerName(chat)}</span>
          <span className="shrink-0 text-xs text-muted">{formatRelative(chat.lastMessageAt)}</span>
        </span>
        <span dir="auto" className="w-full truncate text-sm text-muted">{previewText(chat)}</span>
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

type Pages = InfiniteData<ChatList, string | null>;
const sentAt = (chat: ChatListItem) => Date.parse(chat.lastMessageAt ?? "");

/** The newest page as it is now, above the older rows already loaded. */
function withNewest(old: Pages, fresh: ChatList): Pages {
  const rows = old.pages.flatMap((page) => page.items);
  const startAgain = { pages: [fresh], pageParams: [null] };
  // A row that has not moved shows that the two parts meet. Without one, chats may be missing between them.
  const meet = fresh.items.some((chat) => rows.some(({ id, lastMessageAt }) => id === chat.id && lastMessageAt === chat.lastMessageAt));
  if (old.pages.length === 1 || !fresh.next || !meet) return startAgain;
  const shown = new Set(fresh.items.map(({ id }) => id));
  const end = sentAt(fresh.items.at(-1)!);
  // A row from the newest part that is not in it any more was deleted or no longer fits the filter.
  const older = rows.filter((chat) => !shown.has(chat.id) && sentAt(chat) <= end);
  return { pages: [fresh, { items: older, next: old.pages.at(-1)!.next }], pageParams: [null, fresh.next] };
}

export function Chats({
  view,
  connection,
  canManage,
  chatId,
  onOpen,
}: {
  view: InstagramView;
  connection: InstagramConnection;
  canManage: boolean;
  chatId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const [filter, setFilter] = useState<ChatFilter>("all");
  const queryClient = useQueryClient();
  const listKey = ["instagram", "chats", filter];
  const load = (before: string | null) => api<ChatList>(`/api/v1/instagram/chats?${toSearchParams({ filter, before })}`);
  const list = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) => load(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    // Only the newest page is read again, below. Loading them all would cost more with every page opened.
    staleTime: Infinity,
    gcTime: 0,
  });
  /** Kept here, because the next refresh clears the error of the list. */
  const [failedFilter, setFailedFilter] = useState<ChatFilter | null>(null);
  const moreFailed = failedFilter === filter;
  const showMore = async () => {
    setFailedFilter(null);
    if ((await list.fetchNextPage()).isFetchNextPageError) setFailedFilter(filter);
  };
  const newest = useQuery({
    queryKey: [...CHATS_POLL, filter],
    queryFn: async () => {
      const fresh = await load(null);
      queryClient.setQueryData<Pages>(listKey, (old) => old && withNewest(old, fresh));
      return true;
    },
    // Not isSuccess: a failed "Show more chats" marks the whole list as failed and keeps its rows.
    enabled: list.data !== undefined,
    retry: 1,
    initialData: true,
    staleTime: Infinity,
    gcTime: 0,
    // React Query stops this while the page is hidden.
    refetchInterval: CHATS_REFRESH_MS,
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
              onClick={() => {
                setFailedFilter(null);
                setFilter(value);
              }}
              className={cn(
                "min-h-11 shrink-0 rounded-lg border border-border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand lg:min-h-8 lg:px-2",
                filter === value ? "border-transparent bg-ink text-background" : "text-muted hover:bg-surface-soft hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {newest.isError && list.data ? <NotRefreshing what="This list" /> : null}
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
                <div className="space-y-2 p-3">
                  {moreFailed ? <p role="alert" className="text-sm text-error dark:text-red-400">More chats could not be loaded.</p> : null}
                  <Button variant="secondary" className="w-full" disabled={list.isFetchingNextPage} onClick={() => void showMore()}>
                    {list.isFetchingNextPage ? "Loading" : moreFailed ? "Try again" : "Show more chats"}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
      <div className={cn("min-h-0 min-w-0", !chatId && "hidden lg:block")}>
        {chatId ? (
          <ChatThread key={chatId} chatId={chatId} view={view} connection={connection} canManage={canManage} onBack={() => onOpen(null)} />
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
