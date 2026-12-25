import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { campaignStatus, plain, sharePost, type Campaign, type CampaignInput } from "@/modules/instagram/campaign-rules";
import { loadConnection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { storeReady } from "@/modules/instagram/products";
import { loadPublicProductDetails } from "@/modules/storefront/public";

export { campaignSchema, campaignStatus, type Campaign, type CampaignInput, type CampaignStatus } from "@/modules/instagram/campaign-rules";

/** Campaigns: a DM with products for people who comment on chosen posts. */
const MAX_OPEN = 20;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------- words

/** After `plain`. A username in a comment says nothing about what the person asks for. */
const USERNAME = /@[a-z0-9._]+/g;

const LETTER = "[\\p{L}\\p{M}\\p{N}]";

/** Whole words only. An edge that is a sign or emoji may touch a letter: "wow😍". */
function hasWord(comment: string, word: string) {
  const text = plain(word);
  const before = new RegExp(`^${LETTER}`, "u").test(text) ? `(?<!${LETTER})` : "";
  const after = new RegExp(`${LETTER}$`, "u").test(text) ? `(?!${LETTER})` : "";
  return new RegExp(`${before}${text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}${after}`, "u").test(comment);
}

// ---------------------------------------------------------------- matching

/**
 * The campaign that answers a comment: a named post beats "all posts", then matching words beat "any comment",
 * then the latest launch. `comment.at` is when it was made, so one that waited is still answered after a planned end.
 */
export function pickCampaign(campaigns: Campaign[], comment: { mediaId: string; text: string; at: Date }): Campaign | null {
  const text = plain(comment.text).replace(USERNAME, " ");
  const launch = (campaign: Campaign) => Date.parse(campaign.launchedAt ?? "");
  const fitting = campaigns.filter(
    (campaign) =>
      campaignStatus(campaign, comment.at) === "active" &&
      launch(campaign) <= comment.at.getTime() &&
      (campaign.posts === "all" || campaign.posts.includes(comment.mediaId)) &&
      (!campaign.words.length || campaign.words.some((word) => hasWord(text, word)))
  );
  const [best] = fitting.sort(
    (a, b) =>
      Number(b.posts !== "all") - Number(a.posts !== "all") ||
      Number(b.words.length > 0) - Number(a.words.length > 0) ||
      launch(b) - launch(a)
  );
  return best ?? null;
}

// ---------------------------------------------------------------- reading

const COLUMNS =
  "id, connection_id, name, all_posts, post_ids, words, product_mode, product_ids, message, public_replies, launched_at, starts_at, ends_at, paused_at, archived_at, created_at, updated_at";

type Row = {
  id: string;
  connection_id: string;
  name: string;
  all_posts: boolean;
  post_ids: string[];
  words: string[];
  product_mode: "pick" | "ai";
  product_ids: string[];
  message: string;
  public_replies: string[];
  launched_at: string | null;
  starts_at: string | null;
  ends_at: string | null;
  paused_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

const toCampaign = (row: Row): Campaign => ({
  id: row.id,
  connectionId: row.connection_id,
  name: row.name,
  posts: row.all_posts ? "all" : row.post_ids,
  words: row.words,
  products: row.product_mode === "ai" ? { mode: "ai" } : { mode: "pick", ids: row.product_ids },
  message: row.message,
  publicReplies: row.public_replies,
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  launchedAt: row.launched_at,
  pausedAt: row.paused_at,
  archivedAt: row.archived_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const refuse = (message: string, details?: { reason: "changed" }) => new AppError(ERROR_CODES.CONFLICT, message, details);
/** `field`: where the editor shows it. */
const invalid = (message: string, field: "startsAt" | "endsAt" | "products") => new AppError(ERROR_CODES.VALIDATION_ERROR, message, { field });
const changedMeanwhile = () => refuse("This campaign was changed a moment ago. Load it again.", { reason: "changed" });

/** Every campaign that is not archived, the newest first. */
export async function readCampaigns(admin: SupabaseClient, organizationId: string): Promise<Campaign[]> {
  const rows = unwrap<Row[]>(
    "read the campaigns",
    await admin
      .from("instagram_campaigns")
      .select(COLUMNS)
      .eq("organization_id", organizationId)
      .is("archived_at", null)
      .order("created_at", { ascending: false })
  );
  return rows.map(toCampaign);
}

export async function readCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
  const row = UUID.test(id)
    ? unwrap<Row | null>(
        "read a campaign",
        await admin.from("instagram_campaigns").select(COLUMNS).eq("organization_id", organizationId).eq("id", id).maybeSingle()
      )
    : null;
  if (!row) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "This campaign was not found.");
  return toCampaign(row);
}

/** An ended or archived campaign stays as it is. */
async function readOpenCampaign(admin: SupabaseClient, organizationId: string, id: string) {
  const campaign = await readCampaign(admin, organizationId, id);
  const status = campaignStatus(campaign, new Date());
  if (status === "ended") throw refuse("This campaign has ended. Create a new one instead.");
  if (status === "archived") throw refuse("This campaign is archived. Create a new one instead.");
  return { campaign, status };
}

/** Other running or scheduled campaigns of the same account that share a post, for a warning in the editor. */
export async function overlappingCampaigns(
  admin: SupabaseClient,
  organizationId: string,
  input: Pick<CampaignInput, "posts">,
  exceptId?: string
): Promise<Array<{ id: string; name: string }>> {
  const { posts } = input;
  const self = exceptId ? await readCampaign(admin, organizationId, exceptId) : null;
  const connectionId = self ? self.connectionId : (await loadConnection(admin, organizationId))?.id;
  const now = new Date();
  return (await readCampaigns(admin, organizationId))
    .filter(
      (other) =>
        other.id !== self?.id &&
        other.connectionId === connectionId &&
        ["active", "scheduled"].includes(campaignStatus(other, now)) &&
        sharePost(posts, other.posts)
    )
    .map(({ id, name }) => ({ id, name }));
}

// ---------------------------------------------------------------- saving

/** Changes the campaign only as it was read: whoever writes second is told, whatever the other one changed. */
async function change(admin: SupabaseClient, organizationId: string, campaign: Campaign, values: Partial<Row>): Promise<Campaign> {
  const row = unwrap<Row | null>(
    "change a campaign",
    await admin
      .from("instagram_campaigns")
      .update({ ...values, updated_at: new Date().toISOString() })
      .eq("organization_id", organizationId)
      .eq("id", campaign.id)
      .eq("updated_at", campaign.updatedAt)
      .select(COLUMNS)
      .maybeSingle()
  );
  if (!row) throw changedMeanwhile();
  return toCampaign(row);
}

/** Stopping DMs never fails because someone else was quicker: it is done to their version. */
async function stop(step: () => Promise<Campaign>): Promise<Campaign> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await step();
    } catch (error) {
      const changed = error instanceof AppError && (error.details as { reason?: string } | undefined)?.reason === "changed";
      if (!changed || tries === 5) throw error;
    }
  }
}

/** A start that was not touched may have passed: the campaign runs since then. A new one that has passed would send DMs at once. */
function checkStart(startsAt: string | null, was: string | null) {
  if (!startsAt || (was && Date.parse(was) === Date.parse(startsAt))) return;
  if (Date.parse(startsAt) <= Date.now()) throw invalid("This time has passed. Choose a later one.", "startsAt");
}

function checkEnd(endsAt: string | null) {
  if (endsAt && Date.parse(endsAt) <= Date.now()) throw invalid("The end is in the past. Choose a later time.", "endsAt");
}

async function checkOwnProducts(admin: SupabaseClient, organizationId: string, products: CampaignInput["products"]) {
  if (products.mode === "ai") return;
  const found = unwrap<Array<{ id: string }>>(
    "check the products",
    await admin.from("products").select("id").eq("organization_id", organizationId).in("id", products.ids)
  );
  if (found.length < products.ids.length) throw invalid("One of these products is no longer in your shop. Choose the products again.", "products");
}

/**
 * Creates a draft, or changes the campaign `id`. Changes count for new comments only: old sends are never touched.
 * `seen` is the updatedAt of the version that was edited: someone else's later change is not written over.
 * `newId`: the draft's id, made in the browser. Sent twice because an answer was lost, it still makes one draft.
 */
export async function saveCampaign(
  admin: SupabaseClient,
  organizationId: string,
  userId: string,
  input: CampaignInput,
  id?: string,
  seen?: string,
  newId?: string
): Promise<Campaign> {
  const current = id ? (await readOpenCampaign(admin, organizationId, id)).campaign : null;
  if (current && seen && current.updatedAt !== seen) throw changedMeanwhile();
  if (newId) {
    // Before the other checks: a draft that is there already is not one too many.
    const [sentBefore] = unwrap<Array<{ id: string }>>(
      "look for a campaign that was sent before",
      await admin.from("instagram_campaigns").select("id").eq("organization_id", organizationId).eq("id", newId)
    );
    if (sentBefore) throw changedMeanwhile();
  }
  checkStart(input.startsAt, current?.startsAt ?? null);
  checkEnd(input.endsAt);
  await checkOwnProducts(admin, organizationId, input.products);
  const values = {
    name: input.name,
    all_posts: input.posts === "all",
    post_ids: input.posts === "all" ? [] : input.posts,
    words: input.words,
    product_mode: input.products.mode,
    product_ids: input.products.mode === "ai" ? [] : input.products.ids,
    message: input.message,
    public_replies: input.publicReplies,
    starts_at: input.startsAt,
    ends_at: input.endsAt,
  };
  if (current) return change(admin, organizationId, current, values);

  const conn = await loadConnection(admin, organizationId);
  if (!conn || conn.status === "DISCONNECTED") {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Connect Instagram before you create a campaign.");
  }
  const now = new Date();
  const open = (await readCampaigns(admin, organizationId)).filter((campaign) => campaignStatus(campaign, now) !== "ended");
  if (open.length >= MAX_OPEN) {
    throw refuse(`You already have ${MAX_OPEN} campaigns, counting drafts and those of an earlier Instagram account. End, archive or delete one first.`);
  }
  const result = await admin
    .from("instagram_campaigns")
    .insert({ ...values, ...(newId ? { id: newId } : {}), organization_id: organizationId, connection_id: conn.id, created_by: userId })
    .select(COLUMNS)
    .single();
  // Sent twice at the same moment.
  if (result.error?.code === "23505") throw changedMeanwhile();
  return toCampaign(unwrap<Row>("save a campaign", result));
}

// ---------------------------------------------------------------- state

const NOT_LAUNCHED = "This campaign has not been launched yet.";

async function readStore(admin: SupabaseClient, organizationId: string, products: CampaignInput["products"]) {
  let step = "store";
  try {
    const store = await storeReady(admin, organizationId);
    if (!store.ok || products.mode === "ai") return { store, allShown: true };
    step = "products";
    // One by one, because two sizes of one product come back as a single card. Sold out is fine: it can come back.
    const shown = await Promise.all(products.ids.map((id) => loadPublicProductDetails(admin, organizationId, [id])));
    return { store, allShown: shown.every((cards) => cards.length > 0) };
  } catch (error) {
    // The store's own errors carry the database's message: it is not logged, and an AppError would show it to the seller.
    const code = error instanceof AppError ? error.code : error instanceof Error ? error.name : "unknown";
    logError("instagram.store_check_failed", { organizationId, step, code });
    throw new Error("Instagram: could not check the store and its products.");
  }
}

async function checkStore(admin: SupabaseClient, organizationId: string, products: CampaignInput["products"]) {
  const { store, allShown } = await readStore(admin, organizationId, products);
  if (!store.ok) {
    throw refuse(store.reason === "unpublished" ? "Publish your store before you launch this campaign." : "Add a product to your store before you launch this campaign.");
  }
  if (!allShown) throw refuse("One of the products is not shown in your store. Show it there, or choose another product.");
}

const reconnect = () => refuse("Connect Instagram again before you launch this campaign.");

async function turnOnReplies(admin: SupabaseClient, organizationId: string, connectionId: string) {
  const on = unwrap<Array<{ id: string }>>(
    "turn on campaign replies",
    await admin
      .from("instagram_connections")
      .update({ comments_on: true, updated_at: new Date().toISOString() })
      .eq("organization_id", organizationId)
      .eq("id", connectionId)
      .eq("status", "CONNECTED")
      .select("id")
  );
  if (!on.length) throw reconnect();
}

/**
 * Also turns campaign replies on for the account. That comes last: a launch that fails must not restart the other
 * campaigns of a seller who had switched replies off. Launching again repairs a switch that failed, and keeps the launch time.
 * `seen` is the updatedAt of the version that the seller saved: only that one is launched.
 */
export async function launchCampaign(admin: SupabaseClient, organizationId: string, id: string, seen?: string): Promise<Campaign> {
  const { campaign, status } = await readOpenCampaign(admin, organizationId, id);
  if (seen && campaign.updatedAt !== seen) throw changedMeanwhile();
  if (status === "paused") throw refuse("This campaign is paused. Resume it instead.");
  const conn = await loadConnection(admin, organizationId);
  if (conn && conn.status !== "DISCONNECTED" && conn.id !== campaign.connectionId) {
    throw refuse("This campaign belongs to another Instagram account. Create a new one for the account that is connected now.");
  }
  if (conn?.status !== "CONNECTED") throw reconnect();
  let launched = campaign;
  if (status === "draft") {
    checkEnd(campaign.endsAt);
    await checkStore(admin, organizationId, campaign.products);
    launched = await change(admin, organizationId, campaign, { launched_at: new Date().toISOString() });
  }
  await turnOnReplies(admin, organizationId, campaign.connectionId);
  return launched;
}

export const pauseCampaign = (admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> =>
  stop(async () => {
    const { campaign, status } = await readOpenCampaign(admin, organizationId, id);
    if (status === "draft") throw refuse(NOT_LAUNCHED);
    return status === "paused" ? campaign : change(admin, organizationId, campaign, { paused_at: new Date().toISOString() });
  });

export async function resumeCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
  const { campaign, status } = await readOpenCampaign(admin, organizationId, id);
  if (status === "draft") throw refuse(NOT_LAUNCHED);
  return status === "paused" ? change(admin, organizationId, campaign, { paused_at: null }) : campaign;
}

/**
 * Final. The start stays, also when it is still to come: without it, comments made before now would be answered. The pause
 * stops DMs for comments that wait already; after a planned end these are still answered. The status reads "ended" in both cases.
 */
export const endCampaign = (admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> =>
  stop(async () => {
    const campaign = await readCampaign(admin, organizationId, id);
    const status = campaignStatus(campaign, new Date());
    if (status === "archived") throw refuse("This campaign is archived.");
    if (status === "draft") throw refuse(NOT_LAUNCHED);
    const now = new Date().toISOString();
    return status === "ended" ? campaign : change(admin, organizationId, campaign, { ends_at: now, paused_at: campaign.pausedAt ?? now });
  });

/** Stops it and takes it out of the list. Its sends and orders stay counted. */
export const archiveCampaign = (admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> =>
  stop(async () => {
    const campaign = await readCampaign(admin, organizationId, id);
    return campaign.archivedAt ? campaign : change(admin, organizationId, campaign, { archived_at: new Date().toISOString() });
  });

export async function deleteDraft(admin: SupabaseClient, organizationId: string, id: string): Promise<void> {
  const campaign = await readCampaign(admin, organizationId, id);
  const keep = () => refuse("Only a draft can be deleted. Archive it instead.");
  if (campaignStatus(campaign, new Date()) !== "draft") throw keep();
  const result = await admin
    .from("instagram_campaigns")
    .delete()
    .eq("organization_id", organizationId)
    .eq("id", id)
    .eq("updated_at", campaign.updatedAt)
    .select("id");
  // The database keeps a campaign that has sends.
  if (result.error?.code === "23503") throw keep();
  if (!unwrap<Array<{ id: string }>>("delete a draft", result).length) throw changedMeanwhile();
}
