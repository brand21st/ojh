"use client";

import { useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { indiaDay } from "@/components/instagram/india-time";
import { ConnectButton, errorText, refusal } from "@/components/instagram/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, toSearchParams } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { MediaPage, PostView } from "@/modules/instagram/campaign-dashboard";
import { LIMITS } from "@/modules/instagram/campaign-rules";

const MEDIA_QUERY = ["instagram", "media"];
const GRID = "grid grid-cols-3 gap-2 sm:grid-cols-4 2xl:grid-cols-5";

export const kindOf = (post: Pick<PostView, "isReel">) => (post.isReel ? "Reel" : "Post");
export const dateOf = (post: Pick<PostView, "postedAt">) => (post.postedAt ? indiaDay(post.postedAt) : "Date not known");

function nameOf(post: PostView) {
  const caption = post.caption?.replace(/\s+/g, " ").trim();
  return [kindOf(post), dateOf(post), post.missingAt ? "deleted on Instagram" : null, caption ? caption.slice(0, 60) : "no caption"].filter(Boolean).join(", ");
}

function PostFace({ post }: { post: PostView }) {
  const [broken, setBroken] = useState(false);
  return (
    <>
      {post.thumbnailUrl && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element -- Instagram's addresses change and expire
        <img src={post.thumbnailUrl} alt="" loading="lazy" onError={() => setBroken(true)} className="aspect-square w-full bg-surface-soft object-cover" />
      ) : (
        <span aria-hidden className="flex aspect-square w-full items-center justify-center bg-surface-soft p-2 text-center text-xs font-medium text-foreground">
          {dateOf(post)}
        </span>
      )}
      <span className="block space-y-0.5 p-2 text-xs">
        <span className="block font-medium text-ink">{kindOf(post)}</span>
        <span className="block text-muted">{post.missingAt ? "Deleted on Instagram" : dateOf(post)}</span>
        {post.caption?.trim() ? (
          <span dir="auto" className="block truncate text-muted">{post.caption}</span>
        ) : (
          <span className="block text-muted">No caption</span>
        )}
      </span>
    </>
  );
}

/** Posts to look at, not to choose. */
export function PostTiles({ posts }: { posts: PostView[] }) {
  return (
    <ul aria-label="Chosen posts" className={cn(GRID, "max-h-[32rem] overflow-y-auto")}>
      {posts.map((post) => (
        <li key={post.id} className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
          <PostFace post={post} />
        </li>
      ))}
    </ul>
  );
}

function Choices({ posts, chosen, label, onToggle }: { posts: PostView[]; chosen: string[]; label: string; onToggle: (post: PostView, box: HTMLInputElement) => void }) {
  const full = chosen.length >= LIMITS.posts;
  return (
    <ul aria-label={label} className={GRID}>
      {posts.map((post) => {
        const checked = chosen.includes(post.id);
        const off = full && !checked;
        return (
          <li key={post.id} className="min-w-0">
            <label
              className={cn(
                "relative block h-full cursor-pointer overflow-hidden rounded-xl border-2 border-border bg-card has-checked:border-brand has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-brand",
                off && "cursor-not-allowed opacity-50"
              )}
            >
              <input type="checkbox" className="peer sr-only" aria-label={nameOf(post)} checked={checked} disabled={off} onChange={(event) => onToggle(post, event.currentTarget)} />
              <PostFace post={post} />
              <span aria-hidden className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border border-border bg-card text-transparent shadow-sm peer-checked:border-brand peer-checked:bg-brand peer-checked:text-white">
                <Check className="size-4" />
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function PostsError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const loggedOut = refusal(error).reason === "reconnect";
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-border p-4 text-sm">
      <p>{errorText(error)}</p>
      {loggedOut ? (
        <ConnectButton label="Reconnect" />
      ) : (
        <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** `known`: what we know about posts that are chosen, also those on a page that is not loaded, or deleted since. */
export function PostPicker({ chosen, known, onToggle }: { chosen: string[]; known: Map<string, PostView>; onToggle: (post: PostView) => void }) {
  const queryClient = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: MEDIA_QUERY,
    queryFn: ({ pageParam }) => api<MediaPage>(`/api/v1/instagram/media?${toSearchParams({ after: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    // Every page is a request to Instagram, which counts them. The seller asks for new posts with a button.
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
  });
  // A post published while the pages loaded moves another one into two of them.
  const posts = [...new Map((list.data?.pages ?? []).flatMap((page) => page.posts).map((post) => [post.id, post])).values()];
  const loaded = new Set(posts.map(({ id }) => id));
  const count = useRef<HTMLParagraphElement>(null);
  /** This tile goes away when it is unticked, and the focus must not go with it. */
  const takeAway = (post: PostView, box: HTMLInputElement) => {
    const tile = box.closest("li");
    ((tile?.nextElementSibling ?? tile?.previousElementSibling)?.querySelector("input") ?? count.current)?.focus();
    onToggle(post);
  };
  const elsewhere = chosen.filter((id) => !loaded.has(id)).flatMap((id) => known.get(id) ?? []);

  let content: ReactNode;
  if (list.isPending) {
    content = (
      <div aria-busy="true" className={GRID}>
        <span className="sr-only" role="status">Loading your posts</span>
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="aspect-[3/4]" />
        ))}
      </div>
    );
  } else if (!list.data) {
    content = <PostsError error={list.error} onRetry={() => void list.refetch()} />;
  } else if (!posts.length) {
    content = <p className="rounded-xl border border-border p-4 text-sm text-muted">You have no posts or reels on Instagram yet. Publish one, then press Refresh.</p>;
  } else {
    content = (
      <div className="max-h-[32rem] space-y-3 overflow-y-auto rounded-xl p-1">
        <Choices label="Your posts and reels" posts={posts} chosen={chosen} onToggle={onToggle} />
        {list.isFetchNextPageError ? (
          <PostsError error={list.error} onRetry={() => void list.fetchNextPage()} />
        ) : list.hasNextPage ? (
          <Button type="button" variant="secondary" className="w-full" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? "Loading" : "Show older posts"}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <p ref={count} role="status" tabIndex={-1} className="tabular-nums outline-none">
          {chosen.length} of {LIMITS.posts} chosen{chosen.length >= LIMITS.posts ? ". Take one away to choose another." : ""}
        </p>
        {list.data ? (
          <Button type="button" variant="ghost" size="xs" className="shrink-0 max-sm:h-11" onClick={() => void queryClient.resetQueries({ queryKey: MEDIA_QUERY, exact: true })}>
            Refresh
          </Button>
        ) : null}
      </div>
      {elsewhere.length ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted">{list.isPending ? "Chosen" : "Chosen, not in the list below"}</p>
          <div className="max-h-[22rem] overflow-y-auto rounded-xl p-1">
            <Choices label="Chosen posts" posts={elsewhere} chosen={chosen} onToggle={takeAway} />
          </div>
        </div>
      ) : null}
      {content}
    </div>
  );
}
