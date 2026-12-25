import { z } from "zod";
import { fromIndiaInput, toIndiaInput } from "@/components/instagram/india-time";
import { addWords } from "@/components/instagram/word-input";
import type { CampaignDetail, PostView } from "@/modules/instagram/campaign-dashboard";
import { campaignSchema, type CampaignInput } from "@/modules/instagram/campaign-rules";

/** What the editor holds. A choice that is not taken keeps its values, so that trying the other one loses nothing. */
export type Form = {
  name: string;
  allPosts: boolean;
  posts: string[];
  anyComment: boolean;
  words: string[];
  /** In the box, and not a word yet. */
  typedWord: string;
  ai: boolean;
  productIds: string[];
  message: string;
  publicReplies: string[];
  startsLater: boolean;
  /** India time, as `datetime-local` has it. */
  startsAt: string;
  hasEnd: boolean;
  endsAt: string;
};

export function toForm(campaign: CampaignDetail | null): Form {
  const { posts, words, products, startsAt, endsAt } = campaign ?? { posts: [], words: [], products: { mode: "pick" as const, ids: [] }, startsAt: null, endsAt: null };
  return {
    name: campaign?.name ?? "",
    allPosts: posts === "all",
    posts: posts === "all" ? [] : posts,
    anyComment: words.length === 0,
    words,
    typedWord: "",
    ai: products.mode === "ai",
    productIds: products.mode === "ai" ? [] : products.ids,
    message: campaign?.message ?? "",
    publicReplies: campaign?.publicReplies ?? [],
    startsLater: startsAt !== null,
    startsAt: startsAt ? toIndiaInput(startsAt) : "",
    hasEnd: endsAt !== null,
    endsAt: endsAt ? toIndiaInput(endsAt) : "",
  };
}

const moment = (time: string | null) => (time ? Date.parse(time) : null);
/** What a seller writes, without its state: a pause changes the campaign, and not this. */
const contentOf = ({ name, posts, words, products, message, publicReplies, startsAt, endsAt }: CampaignInput) =>
  JSON.stringify([name, posts, words, products.mode === "ai" ? "ai" : products.ids, message, publicReplies, moment(startsAt), moment(endsAt)]);
export const sameContent = (a: CampaignInput, b: CampaignInput) => contentOf(a) === contentOf(b);

/** What the browser keeps of unsaved text. */
export type Unsaved = {
  form: Form;
  /** The version that the text began with. Null for a new campaign. */
  base: CampaignDetail | null;
  /** The id that a new campaign is saved under. */
  newId: string;
  /** What was last sent under that id, with or without an answer. */
  sent: CampaignInput | null;
  posts: PostView[];
};

const texts = z.array(z.string());
const anyTime = z.string().refine((value) => !Number.isNaN(Date.parse(value))).nullable();
const contentShape = {
  name: z.string(),
  posts: z.union([z.literal("all"), texts]),
  words: texts,
  products: z.union([z.object({ mode: z.literal("ai") }), z.object({ mode: z.literal("pick"), ids: texts })]),
  message: z.string(),
  publicReplies: texts,
  startsAt: anyTime,
  endsAt: anyTime,
};
const postsShape = z.array(z.looseObject({ id: z.string(), caption: z.string().nullable(), postedAt: anyTime }));
const unsavedShape = z.object({
  form: z.object({
    name: z.string(),
    allPosts: z.boolean(),
    posts: texts,
    anyComment: z.boolean(),
    words: texts,
    typedWord: z.string(),
    ai: z.boolean(),
    productIds: texts,
    message: z.string(),
    publicReplies: texts,
    startsLater: z.boolean(),
    startsAt: z.string(),
    hasEnd: z.boolean(),
    endsAt: z.string(),
  }),
  base: z
    .looseObject({
      ...contentShape,
      id: z.string(),
      updatedAt: z.string(),
      launchedAt: anyTime,
      pausedAt: anyTime,
      archivedAt: anyTime,
      chosenPosts: postsShape,
      chosenProducts: z.array(z.looseObject({ id: z.string() })).nullable(),
    })
    .nullable(),
  newId: z.string().min(1),
  sent: z.object(contentShape).nullable(),
  posts: postsShape,
});

/** Null when it is not what this version of the editor keeps: another one may have stored it before an update. */
export const asUnsaved = (kept: unknown): Unsaved | null => (unsavedShape.safeParse(kept).success ? (kept as Unsaved) : null);

/** Takes in a word that was typed without Enter. */
export const withTypedWord = (form: Form): Form =>
  form.typedWord.trim() && !form.anyComment ? { ...form, words: addWords(form.words, form.typedWord), typedWord: "" } : form;

/** Why AI cannot choose the products, or null when it can. */
export function whyNoAi(form: Pick<Form, "allPosts" | "posts">, known: Map<string, PostView>): string | null {
  if (form.allPosts) return "Not possible with all posts. AI reads the caption of each post you choose.";
  if (!form.posts.length) return "Choose posts first. AI picks the products from their captions.";
  const silent = form.posts.filter((id) => !known.get(id)?.caption?.trim()).length;
  if (!silent) return null;
  return silent === form.posts.length ? "Your chosen posts have no caption that AI can read." : `${silent} of your chosen posts ${silent === 1 ? "has" : "have"} no caption that AI can read.`;
}

/** For a new draft with this text: dates that have passed would keep it from being saved. `leftOut`: there were some. */
export function withoutPassedDates(form: Form): { form: Form; leftOut: boolean } {
  const passed = (value: string) => Date.parse(fromIndiaInput(value) ?? "") <= Date.now();
  const start = form.startsLater && passed(form.startsAt);
  const end = form.hasEnd && passed(form.endsAt);
  return { form: { ...form, startsLater: form.startsLater && !start, hasEnd: form.hasEnd && !end }, leftOut: start || end };
}

export type Errors = Partial<Record<string, string>>;

/** The input box holds no seconds, so a time that was not touched is sent as it was. */
function time(value: string, was: string | null | undefined) {
  return was && toIndiaInput(was) === value ? was : fromIndiaInput(value);
}

/** What to send, or what is wrong, by field. A public reply has its place in the name: `publicReplies.0`. */
export function check(form: Form, saved: CampaignDetail | null, known: Map<string, PostView>): { input: CampaignInput; errors: null } | { input: null; errors: Errors } {
  const startsAt = form.startsLater ? time(form.startsAt, saved?.startsAt) : null;
  const endsAt = form.hasEnd ? time(form.endsAt, saved?.endsAt) : null;
  const result = campaignSchema.safeParse({
    name: form.name,
    posts: form.allPosts ? "all" : form.posts,
    words: form.anyComment ? [] : form.words,
    products: form.ai ? { mode: "ai" } : { mode: "pick", ids: form.productIds },
    message: form.message,
    publicReplies: form.publicReplies,
    startsAt,
    endsAt,
  });
  const errors: Errors = {};
  for (const { path, message } of result.error?.issues ?? []) errors[path[0] === "publicReplies" && path.length > 1 ? path.slice(0, 2).join(".") : String(path[0])] ??= message;
  if (!form.anyComment && !form.words.length) errors.words = "Add at least one word, or choose any comment.";
  if (form.ai && whyNoAi(form, known)) errors.products = "AI cannot choose for these posts. Choose the products yourself, or change the posts.";
  if (form.startsLater) {
    if (!startsAt) errors.startsAt = "Choose a date and time.";
    // A running campaign keeps the start it had.
    else if (Date.parse(startsAt) <= Date.now() && !(saved?.launchedAt && startsAt === saved.startsAt)) {
      errors.startsAt = `This time has passed. Choose a later one, or start ${saved?.launchedAt ? "now" : "at launch"}.`;
    }
  }
  if (form.hasEnd) {
    if (!endsAt) errors.endsAt = "Choose a date and time.";
    else if (Date.parse(endsAt) <= Date.now()) errors.endsAt = "The end is in the past. Choose a later time.";
  }
  return result.success && !Object.keys(errors).length ? { input: result.data, errors: null } : { input: null, errors };
}
