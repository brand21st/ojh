import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { InstagramError, getPost, getPostNumbers, type Post, type PostNumbers } from "@/modules/instagram/client";
import { loadConnection, loadToken, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { isInstagramOpenForOrg } from "@/modules/instagram/flags";
import { reactTo } from "@/modules/instagram/reply";

/** What a seller's posts look like, and Instagram's own numbers for them. */
const POSTS_A_RUN = 20;
const INDIA_MS = 5.5 * 60 * 60_000;

/** The date in India, such as 2026-12-25. */
const indiaDay = (time: Date) => new Date(time.getTime() + INDIA_MS).toISOString().slice(0, 10);

/** Saves what Instagram says now. A post that was missing is back. What we worked out about a post, such as its products, stays. */
export async function savePosts(admin: SupabaseClient, conn: Connection, posts: Post[]): Promise<void> {
  const now = new Date().toISOString();
  const row = (post: Post) => ({
    organization_id: conn.organizationId,
    connection_id: conn.id,
    media_id: post.id,
    permalink: post.permalink,
    thumbnail_url: post.thumbnailUrl,
    is_reel: post.isReel,
    posted_at: post.postedAt,
    missing_at: null,
    details_at: now,
  });
  // Apart, because all rows of one request must have the same columns. Without a caption the known one stays.
  const lists = [
    posts.filter((post) => !post.captionRefused).map((post) => ({ ...row(post), caption: post.caption })),
    posts.filter((post) => post.captionRefused).map(row),
  ];
  for (const list of lists) {
    if (list.length) unwrap("save posts", await admin.from("instagram_posts").upsert(list, { onConflict: "connection_id,media_id" }));
  }
}

/** The answer of getPost. Null marks the post as missing since now, and keeps all that is known about it. */
export async function savePost(admin: SupabaseClient, conn: Connection, mediaId: string, post: Post | null): Promise<void> {
  if (post) return savePosts(admin, conn, [{ ...post, id: mediaId }]);
  const ids = { organization_id: conn.organizationId, connection_id: conn.id, media_id: mediaId };
  const missing = { missing_at: new Date().toISOString() };
  const table = () => admin.from("instagram_posts");
  unwrap("save a missing post", await table().upsert({ ...ids, ...missing }, { onConflict: "connection_id,media_id", ignoreDuplicates: true }));
  unwrap(
    "mark a post as missing",
    await table().update(missing).eq("organization_id", conn.organizationId).eq("connection_id", conn.id).eq("media_id", mediaId).is("missing_at", null)
  );
}

/** Leaves out what Instagram did not give, so a number known from earlier that day stays. */
async function saveNumbers(admin: SupabaseClient, conn: Connection, mediaId: string, numbers: PostNumbers, day: string) {
  const known = Object.fromEntries(Object.entries(numbers).filter(([, value]) => value !== null));
  if (!Object.keys(known).length) return false;
  unwrap(
    "save post numbers",
    await admin
      .from("instagram_post_numbers")
      .upsert({ organization_id: conn.organizationId, connection_id: conn.id, media_id: mediaId, day, ...known }, { onConflict: "connection_id,media_id,day" })
  );
  return true;
}

/** It is normal for a new post and for one inside an album. */
async function noteEmpty(admin: SupabaseClient, conn: Connection, mediaId: string, day: string) {
  logInfo("instagram.post_numbers_empty", { organizationId: conn.organizationId, connectionId: conn.id });
  unwrap(
    "note empty numbers",
    await admin.from("instagram_posts").update({ numbers_empty_on: day }).eq("organization_id", conn.organizationId).eq("connection_id", conn.id).eq("media_id", mediaId)
  );
}

type DuePost = { organization_id: string; connection_id: string; media_id: string; empty_today: boolean };

async function readDetails(admin: SupabaseClient, conn: Connection, token: string, mediaId: string): Promise<Post | null> {
  let post: Post | null;
  try {
    post = await getPost(token, mediaId);
  } catch (error) {
    // A bare code 10 is about this post, not about the login.
    if (error instanceof InstagramError && error.kind === "auth" && error.code !== 10) await reactTo(admin, conn, token, error);
    throw error;
  }
  await savePost(admin, conn, mediaId, post);
  return post;
}

/** One account's posts, one after the other. Returns how many Instagram told us about. */
async function refreshAccount(admin: SupabaseClient, posts: DuePost[], now: Date, hasTime: () => boolean): Promise<number> {
  const today = indiaDay(now);
  let refreshed = 0;
  for (const { organization_id: organizationId, connection_id: connectionId, media_id: mediaId, empty_today: emptyToday } of posts) {
    if (!hasTime()) break;
    let hasDetails = false;
    try {
      // Before anything can fail: a post that keeps failing must not come first again in the next run.
      const mine = unwrap<boolean>(
        "claim a post",
        await admin.rpc("instagram_claim_post", { p_org: organizationId, p_connection: connectionId, p_media: mediaId, p_now: now.toISOString() })
      );
      if (!mine || !isInstagramOpenForOrg(organizationId)) continue;
      const conn = await loadConnection(admin, organizationId);
      const token = conn?.id === connectionId ? await loadToken(admin, connectionId) : null;
      if (!conn || !token) break;
      const post = await readDetails(admin, conn, token, mediaId);
      hasDetails = true;
      refreshed += 1;
      if (!post || !conn.insightsAllowed) continue;
      const saved = await saveNumbers(admin, conn, mediaId, await getPostNumbers(token, mediaId), today);
      if (!saved && !emptyToday) await noteEmpty(admin, conn, mediaId, today);
    } catch (error) {
      const known = error instanceof InstagramError ? error : null;
      logError("instagram.post_not_refreshed", {
        organizationId,
        connectionId,
        kind: known?.kind ?? "internal",
        code: known?.code,
        message: error instanceof Error ? error.message : "unknown",
      });
      // Only for this run. It is only reading, so messages and answers to comments do not wait for it.
      if (known?.kind === "rate_limit") break;
      // The login is lost. While reading numbers it can also be only their permission.
      if (known?.kind === "auth" && known.code !== 10 && !hasDetails) break;
    }
  }
  return refreshed;
}

/**
 * Reads the link, picture, caption and numbers of up to 20 posts that are due (see instagram_due_posts). Accounts go side
 * by side, so a slow one holds up only itself. One post can take 7 slow calls, about 70 seconds: none begins without
 * `hasTime`. Safe to run twice at once. Returns how many posts Instagram told us about.
 */
export async function refreshPostNumbers(admin: SupabaseClient, now: Date, hasTime: () => boolean = () => true): Promise<number> {
  const due = unwrap<DuePost[]>("find posts to refresh", await admin.rpc("instagram_due_posts", { p_limit: POSTS_A_RUN, p_now: now.toISOString() }));
  const accounts = [...new Set(due.map((post) => post.connection_id))];
  const counts = await Promise.all(accounts.map((id) => refreshAccount(admin, due.filter((post) => post.connection_id === id), now, hasTime)));
  return counts.reduce((sum, count) => sum + count, 0);
}
