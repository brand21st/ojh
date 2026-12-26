import { z } from "zod";
import { LIMITS } from "@/modules/instagram/campaign-rules";

/** The longest text Instagram takes, in bytes. */
export const MAX_DM_BYTES = 1000;

/** What a story rule is: the `config` of a row in instagram_rules. The browser uses it too: keep it free of server imports. */

const uuid = z.string().toLowerCase().pipe(z.uuid());

/** A link ends this long after it was made, also when the story stays in a highlight. The seller cannot see or change it once the story is gone. */
export const LINK_HOURS = 48;

/** The products for people who reply to this story. */
export const storyReplyRuleSchema = z.strictObject({
  storyId: z.string().trim().min(1).max(100),
  productIds: z
    .array(uuid)
    .min(1, "Choose at least one product.")
    .max(LIMITS.products, `Choose at most ${LIMITS.products} products.`)
    .transform((ids) => [...new Set(ids)]),
});

/** The seller's words, then the coupon on its own line. */
export const mentionText = (message: string, coupon: string | null) => (coupon ? `${message}\n${coupon}` : message);

/** The thank-you for people who mention the shop in their story. */
export const storyMentionRuleSchema = z.strictObject({
  message: z.string().trim().min(1, "Write the message.").max(LIMITS.message, `Use at most ${LIMITS.message} characters.`),
  couponId: uuid.nullable(),
});

/** What the dashboard sends for a story. No products takes the link away. */
export const storyLinkSchema = z.strictObject({
  storyId: storyReplyRuleSchema.shape.storyId,
  productIds: z
    .array(uuid)
    .max(LIMITS.products, `Choose at most ${LIMITS.products} products.`)
    .transform((ids) => [...new Set(ids)]),
});
export const storyMentionSchema = storyMentionRuleSchema.extend({ on: z.boolean() });

export type StoryReplyRule = z.output<typeof storyReplyRuleSchema>;
export type StoryMentionRule = z.output<typeof storyMentionRuleSchema>;
