import { z } from "zod";
import { LIMITS } from "@/modules/instagram/campaign-rules";

/** What a story rule is: the `config` of a row in instagram_rules. The browser uses it too: keep it free of server imports. */

const uuid = z.string().toLowerCase().pipe(z.uuid());

/** The products for people who reply to this story. */
export const storyReplyRuleSchema = z.strictObject({
  storyId: z.string().trim().min(1).max(100),
  productIds: z
    .array(uuid)
    .min(1, "Choose at least one product.")
    .max(LIMITS.products, `Choose at most ${LIMITS.products} products.`)
    .transform((ids) => [...new Set(ids)]),
});

/** The thank-you for people who mention the shop in their story. */
export const storyMentionRuleSchema = z.strictObject({
  message: z.string().trim().min(1, "Write the message.").max(LIMITS.message, `Use at most ${LIMITS.message} characters.`),
  couponId: uuid.nullable(),
});

export type StoryReplyRule = z.output<typeof storyReplyRuleSchema>;
export type StoryMentionRule = z.output<typeof storyMentionRuleSchema>;
