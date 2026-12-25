import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { loadConnection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { storeReady } from "@/modules/instagram/products";
import { loadPublicProductDetails } from "@/modules/storefront/public";

/** Campaigns: a DM with products for people who comment on chosen posts. */
const MAX_OPEN = 20;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------- words

/** Malayalam letters that are stored as one sign, or as this letter + U+0D4D + a joiner. Unicode does not treat the two as equal. */
const CHILLU: Record<string, string> = { ണ: "\u0d7a", ന: "\u0d7b", ര: "\u0d7c", ല: "\u0d7d", ള: "\u0d7e", ക: "\u0d7f" };

/** Comments and words are compared in this form. Other joiners and emoji style marks cannot be seen, so they do not count. */
const plain = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    // Not in "ksha": there the joiner changes only the look.
    .replace(/([ണനരലള]|ക(?!\u0d4d\u200d\u0d37))\u0d4d\u200d/g, (_, letter: string) => CHILLU[letter])
    .replace(/[\u200c\u200d\ufe0f]/g, "")
    // "nta" is typed with either form of the first letter.
    .replace(/\u0d7b\u0d4d?\u0d31/g, "\u0d28\u0d4d\u0d31")
    .replace(/\s+/g, " ")
    .trim();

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

function cleanWords(words: string[]) {
  const byForm = new Map<string, string>();
  for (const word of words) {
    const form = plain(word);
    if (form && !byForm.has(form)) byForm.set(form, word.trim().replace(/\s+/g, " "));
  }
  return [...byForm.values()];
}

// ---------------------------------------------------------------- what a seller enters

const unique = (values: string[]) => [...new Set(values)];
const time = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString()).nullable();

export const campaignSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    posts: z.union([z.literal("all"), z.array(z.string().trim().min(1).max(100)).min(1).max(50).transform(unique)]),
    /** Empty means any comment. */
    words: z.array(z.string().max(100)).transform(cleanWords).pipe(z.array(z.string().refine((word) => !/^@|@[a-z0-9._]/.test(plain(word)), "Words cannot include a username such as @name.")).max(20)),
    products: z.discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("pick"), ids: z.array(z.string().toLowerCase().pipe(z.uuid())).min(1).max(3).transform(unique) }),
      z.strictObject({ mode: z.literal("ai") }),
    ]),
    message: z.string().trim().min(1).max(300),
    publicReplies: z.array(z.string().trim().min(1).max(150)).max(5),
    startsAt: time,
    endsAt: time,
  })
  .refine(({ startsAt, endsAt }) => !startsAt || !endsAt || Date.parse(endsAt) > Date.parse(startsAt), {
    path: ["endsAt"],
    message: "The end must be after the start.",
  });

export type CampaignInput = z.output<typeof campaignSchema>;

export type Campaign = CampaignInput & {
  id: string;
  /** The Instagram account it belongs to. */
  connectionId: string;
  launchedAt: string | null;
  pausedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CampaignStatus = "draft" | "scheduled" | "active" | "paused" | "ended" | "archived";

// ---------------------------------------------------------------- status and matching

/** Worked out, never stored, so no job has to start or end a campaign. */
export function campaignStatus(
  row: Pick<Campaign, "launchedAt" | "startsAt" | "endsAt" | "pausedAt" | "archivedAt">,
  now: Date
): CampaignStatus {
  if (row.archivedAt) return "archived";
  if (!row.launchedAt) return "draft";
  if (row.endsAt && Date.parse(row.endsAt) <= now.getTime()) return "ended";
  if (row.pausedAt) return "paused";
  if (row.startsAt && Date.parse(row.startsAt) > now.getTime()) return "scheduled";
  return "active";
}

/**
 * The campaign that answers a comment: a named post beats "all posts", then matching words beat "any comment",
 * then the latest launch. `comment.at` is when it was made, so one that waited is still answered after the end.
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

const refuse = (message: string) => new AppError(ERROR_CODES.CONFLICT, message);
const invalid = (message: string) => new AppError(ERROR_CODES.VALIDATION_ERROR, message);
const changedMeanwhile = () => refuse("This campaign was changed a moment ago. Load it again.");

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

async function readCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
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
        (posts === "all" || other.posts === "all" || other.posts.some((post) => posts.includes(post)))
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

function checkEnd(endsAt: string | null) {
  if (endsAt && Date.parse(endsAt) <= Date.now()) throw invalid("The end is in the past. Choose a later time.");
}

async function checkOwnProducts(admin: SupabaseClient, organizationId: string, products: CampaignInput["products"]) {
  if (products.mode === "ai") return;
  const found = unwrap<Array<{ id: string }>>(
    "check the products",
    await admin.from("products").select("id").eq("organization_id", organizationId).in("id", products.ids)
  );
  if (found.length < products.ids.length) throw invalid("One of these products is no longer in your shop. Choose the products again.");
}

/** Creates a draft, or changes the campaign `id`. Changes count for new comments only: old sends are never touched. */
export async function saveCampaign(
  admin: SupabaseClient,
  organizationId: string,
  userId: string,
  input: CampaignInput,
  id?: string
): Promise<Campaign> {
  const current = id ? (await readOpenCampaign(admin, organizationId, id)).campaign : null;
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
  return toCampaign(
    unwrap<Row>(
      "save a campaign",
      await admin
        .from("instagram_campaigns")
        .insert({ ...values, organization_id: organizationId, connection_id: conn.id, created_by: userId })
        .select(COLUMNS)
        .single()
    )
  );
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
 */
export async function launchCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
  const { campaign, status } = await readOpenCampaign(admin, organizationId, id);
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

export async function pauseCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
  const { campaign, status } = await readOpenCampaign(admin, organizationId, id);
  if (status === "draft") throw refuse(NOT_LAUNCHED);
  return status === "paused" ? campaign : change(admin, organizationId, campaign, { paused_at: new Date().toISOString() });
}

export async function resumeCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
  const { campaign, status } = await readOpenCampaign(admin, organizationId, id);
  if (status === "draft") throw refuse(NOT_LAUNCHED);
  return status === "paused" ? change(admin, organizationId, campaign, { paused_at: null }) : campaign;
}

/** Final. The start stays, also when it is still to come: without it, comments made before now would be answered. */
export async function endCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
  const campaign = await readCampaign(admin, organizationId, id);
  const status = campaignStatus(campaign, new Date());
  if (status === "archived") throw refuse("This campaign is archived.");
  if (status === "draft") throw refuse(NOT_LAUNCHED);
  return status === "ended" ? campaign : change(admin, organizationId, campaign, { ends_at: new Date().toISOString() });
}

/** Stops it and takes it out of the list. Its sends and orders stay counted. */
export async function archiveCampaign(admin: SupabaseClient, organizationId: string, id: string): Promise<Campaign> {
  const campaign = await readCampaign(admin, organizationId, id);
  return campaign.archivedAt ? campaign : change(admin, organizationId, campaign, { archived_at: new Date().toISOString() });
}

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
