import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { campaignList, type CampaignSummary, type Funnel } from "@/modules/instagram/analytics";
import { campaignStatus, readCampaign, readCampaigns, type Campaign, type CampaignStatus } from "@/modules/instagram/campaigns";
import { InstagramError, listPosts } from "@/modules/instagram/client";
import { waitEnd } from "@/modules/instagram/comments";
import { loadConnection, loadToken, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { savePosts } from "@/modules/instagram/posts";
import { chosenProducts, type ChosenProduct } from "@/modules/instagram/products";
import { reactTo } from "@/modules/instagram/reply";

/** What the campaign screens read. Every query names the workspace. */

// ---------------------------------------------------------------- posts

export type PostView = {
  id: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  /** Null also when Instagram does not give captions. */
  caption: string | null;
  isReel: boolean;
  postedAt: string | null;
  /** Set when the post was deleted from Instagram. */
  missingAt: string | null;
};
export type MediaPage = { posts: PostView[]; next: string | null };

type PostRow = { media_id: string; permalink: string | null; thumbnail_url: string | null; caption: string | null; is_reel: boolean; posted_at: string | null; missing_at: string | null };

/** What we saved about these posts, in the order given. One that we know nothing about has only its id. */
async function savedPosts(admin: SupabaseClient, organizationId: string, connectionId: string, ids: string[]): Promise<PostView[]> {
  if (!ids.length) return [];
  const rows = unwrap<PostRow[]>(
    "read posts",
    await admin
      .from("instagram_posts")
      .select("media_id, permalink, thumbnail_url, caption, is_reel, posted_at, missing_at")
      .eq("organization_id", organizationId)
      .eq("connection_id", connectionId)
      .in("media_id", ids)
  );
  const byId = new Map(rows.map((row) => [row.media_id, row]));
  return ids.map((id) => {
    const row = byId.get(id);
    return {
      id,
      permalink: row?.permalink ?? null,
      thumbnailUrl: row?.thumbnail_url ?? null,
      caption: row?.caption ?? null,
      isReel: row?.is_reel ?? false,
      postedAt: row?.posted_at ?? null,
      missingAt: row?.missing_at ?? null,
    };
  });
}

type Shown = "posts" | "stories";

const loginNeeded = (what: Shown) =>
  new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, `Instagram asks you to log in again before PostBus can show your ${what}.`, { reason: "reconnect" });

function readError(error: InstagramError, what: Shown) {
  if (error.kind === "auth") return loginNeeded(what);
  if (error.kind === "rate_limit") return new AppError(ERROR_CODES.RATE_LIMITED, "Instagram is busy with your account. Wait a few minutes, then try again.");
  return new AppError(ERROR_CODES.PROVIDER_ERROR, `Instagram did not show your ${what} just now. Try again in a minute.`);
}

/** Reads something of the account for a screen. A failure is an AppError in plain words. */
export async function readAccount<T>(admin: SupabaseClient, conn: Connection, what: Shown, read: (token: string) => Promise<T>): Promise<T> {
  const token = await loadToken(admin, conn.id);
  if (!token) throw loginNeeded(what);
  try {
    return await read(token);
  } catch (error) {
    if (!(error instanceof InstagramError)) throw error;
    logError(`instagram.${what}_not_listed`, { organizationId: conn.organizationId, connectionId: conn.id, kind: error.kind, code: error.code });
    // A limit is met only for reading, so messages do not wait for it. A bare code 10 is a missing permission, not a lost login.
    if (error.kind === "auth" && error.code !== 10) await reactTo(admin, conn, token, error);
    throw readError(error, what);
  }
}

/** The connected account, or the refusal that every screen shows. */
export async function connectedAccount(admin: SupabaseClient, organizationId: string): Promise<Connection> {
  const conn = await loadConnection(admin, organizationId);
  if (!conn || conn.status === "DISCONNECTED") throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Connect an Instagram account first.");
  return conn;
}

/** One page of the account's posts, the newest first. `after` is `next` of the page before. */
export async function mediaPage(admin: SupabaseClient, organizationId: string, after?: string): Promise<MediaPage> {
  const conn = await connectedAccount(admin, organizationId);
  const page = await readAccount(admin, conn, "posts", (token) => listPosts(token, conn.igUserId, after));
  await savePosts(admin, conn, page.posts);
  // Read back: it may know a caption that Instagram did not give this time.
  return { posts: await savedPosts(admin, organizationId, conn.id, page.posts.map(({ id }) => id)), next: page.next };
}

// ---------------------------------------------------------------- the list

export type CampaignRow = CampaignSummary &
  Funnel & {
    /** False when it belongs to an Instagram account that was connected before. */
    current: boolean;
    /** Null when AI chooses, when the campaign is over, or when the store could not be checked. */
    products: { total: number; notForSale: string[] } | null;
  };
export type CampaignListView = {
  campaigns: CampaignRow[];
  /** Set while Instagram's limit holds back answers to comments. */
  repliesWaitUntil: string | null;
};

const OPEN: CampaignStatus[] = ["draft", "scheduled", "active", "paused"];

/** For each open campaign, the products it names that customers cannot buy now. A store that cannot be read hides no campaign. */
async function productProblems(admin: SupabaseClient, organizationId: string, campaigns: Campaign[]) {
  const named = campaigns.flatMap(({ id, products }) => (products.mode === "pick" ? [{ id, ids: products.ids }] : []));
  try {
    const found = new Map((await chosenProducts(admin, organizationId, named.flatMap(({ ids }) => ids))).map((product) => [product.id, product]));
    return new Map(
      named.map(({ id, ids }) => {
        const bad = ids.flatMap((product) => found.get(product) ?? []).filter(({ state }) => state !== "for_sale");
        return [id, { total: ids.length, notForSale: bad.map(({ name }) => name ?? "A deleted product") }];
      })
    );
  } catch {
    return new Map<string, CampaignRow["products"]>();
  }
}

export async function campaignListView(admin: SupabaseClient, organizationId: string, archived: boolean): Promise<CampaignListView> {
  const conn = await loadConnection(admin, organizationId);
  const openOnes = async () => {
    const now = new Date();
    const all = archived ? [] : await readCampaigns(admin, organizationId);
    return all.filter((item) => item.connectionId === conn?.id && OPEN.includes(campaignStatus(item, now)));
  };
  const [rows, problems] = await Promise.all([
    campaignList(admin, organizationId, { archived }),
    openOnes().then((campaigns) => productProblems(admin, organizationId, campaigns)),
  ]);
  return {
    campaigns: rows.map((row) => ({ ...row, current: row.connectionId === conn?.id, products: problems.get(row.id) ?? null })),
    repliesWaitUntil: conn?.status === "CONNECTED" ? (waitEnd(conn)?.toISOString() ?? null) : null,
  };
}

// ---------------------------------------------------------------- one campaign

export type CampaignDetail = Omit<Campaign, "connectionId"> & {
  status: CampaignStatus;
  current: boolean;
  /** Empty for "all posts". */
  chosenPosts: PostView[];
  /** Empty when AI chooses. Null when they could not be read: a change that is done is not reported as failed for that. */
  chosenProducts: ChosenProduct[] | null;
};

/** `campaign`: its id, or the campaign when it was just read. */
export async function campaignDetail(admin: SupabaseClient, organizationId: string, campaign: string | Campaign): Promise<CampaignDetail> {
  const { connectionId, ...rest } = typeof campaign === "string" ? await readCampaign(admin, organizationId, campaign) : campaign;
  const [conn, posts, products]: [Connection | null, PostView[], ChosenProduct[] | null] = await Promise.all([
    loadConnection(admin, organizationId),
    rest.posts === "all" ? [] : savedPosts(admin, organizationId, connectionId, rest.posts),
    rest.products.mode === "ai" ? [] : chosenProducts(admin, organizationId, rest.products.ids).catch(() => null),
  ]);
  return { ...rest, status: campaignStatus(rest, new Date()), current: conn?.id === connectionId, chosenPosts: posts, chosenProducts: products };
}
