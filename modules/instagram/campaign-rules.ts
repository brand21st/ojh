import { z } from "zod";

/** What a campaign is and what a seller may enter. The browser uses it too: keep it free of server imports. */

// ---------------------------------------------------------------- words

/** Malayalam letters that are stored as one sign, or as this letter + U+0D4D + a joiner. Unicode does not treat the two as equal. */
const CHILLU: Record<string, string> = { ണ: "\u0d7a", ന: "\u0d7b", ര: "\u0d7c", ല: "\u0d7d", ള: "\u0d7e", ക: "\u0d7f" };

/** Comments and words are compared in this form. Other joiners and emoji style marks cannot be seen, so they do not count. */
export const plain = (text: string) =>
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

export function cleanWords(words: string[]) {
  const byForm = new Map<string, string>();
  for (const word of words) {
    const form = plain(word);
    if (form && !byForm.has(form)) byForm.set(form, word.trim().replace(/\s+/g, " "));
  }
  return [...byForm.values()];
}

// ---------------------------------------------------------------- what a seller enters

/** Also what the editor counts against. Lengths are in characters. */
export const LIMITS = { name: 80, posts: 50, words: 20, word: 100, products: 3, message: 300, replies: 5, reply: 150 } as const;

const atMost = (max: number) => `Use at most ${max} characters.`;
const unique = (values: string[]) => [...new Set(values)];
const time = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString()).nullable();

/** The messages are for sellers: the editor shows them at the field. */
export const campaignSchema = z
  .strictObject({
    name: z.string().trim().min(1, "Give the campaign a name.").max(LIMITS.name, atMost(LIMITS.name)),
    posts: z.union([z.literal("all"), z.array(z.string().trim().min(1).max(100)).min(1).max(LIMITS.posts).transform(unique)], `Choose 1 to ${LIMITS.posts} posts, or all posts.`),
    /** Empty means any comment. */
    words: z
      .array(z.string().max(LIMITS.word, `Use at most ${LIMITS.word} characters for a word.`))
      .transform(cleanWords)
      .pipe(
        z
          .array(z.string().refine((word) => !/^@|@[a-z0-9._]/.test(plain(word)), "Words cannot include a username such as @name."))
          .max(LIMITS.words, `Use at most ${LIMITS.words} words.`)
      ),
    products: z.discriminatedUnion("mode", [
      z.strictObject({
        mode: z.literal("pick"),
        ids: z
          .array(z.string().toLowerCase().pipe(z.uuid()))
          .min(1, "Choose at least one product.")
          .max(LIMITS.products, `Choose at most ${LIMITS.products} products.`)
          .transform(unique),
      }),
      z.strictObject({ mode: z.literal("ai") }),
    ]),
    message: z.string().trim().min(1, "Write the message.").max(LIMITS.message, atMost(LIMITS.message)),
    publicReplies: z
      .array(z.string().trim().min(1, "Write the reply, or remove it.").max(LIMITS.reply, atMost(LIMITS.reply)))
      .max(LIMITS.replies, `Use at most ${LIMITS.replies} replies.`),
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

// ---------------------------------------------------------------- status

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

/** Whether both could answer a comment on the same post. */
export const sharePost = (a: Campaign["posts"], b: Campaign["posts"]) => a === "all" || b === "all" || a.some((post) => b.includes(post));
