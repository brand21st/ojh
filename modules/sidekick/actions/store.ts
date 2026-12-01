import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { SidekickCtx } from "@/modules/sidekick/context";

/** Matches the kind check on sidekick_pending_actions. */
export type ActionKind = "retry_bookings" | "book_ready_orders" | "fix_order_address" | "wallet_recharge" | "create_ticket";

/** What the Confirm/Cancel card shows. */
export type ActionPreview = {
  title: string;
  items: Array<{ label: string; detail?: string }>;
  skipped: Array<{ label: string; reason: string }>;
  confirmLabel: string;
};

export const PENDING_ACTION_TTL_MS = 15 * 60 * 1000;

/**
 * Stores a proposal for the merchant to confirm. Nothing else is written: the action runs only
 * after confirmation, in a separate step. Service role, because authenticated is select-only on
 * sidekick tables; org, user and thread always come from the server-side context.
 */
export async function createPendingAction(
  ctx: SidekickCtx,
  kind: ActionKind,
  payload: unknown,
  preview: ActionPreview
): Promise<{ actionId: string; preview: ActionPreview; expiresAt: string }> {
  const expiresAt = new Date(Date.now() + PENDING_ACTION_TTL_MS).toISOString();
  const { data, error } = await ctx.admin
    .from("sidekick_pending_actions")
    .insert({
      organization_id: ctx.tenant.organizationId,
      user_id: ctx.tenant.userId,
      thread_id: ctx.threadId,
      kind,
      payload,
      preview,
      expires_at: expiresAt,
    })
    .select("id")
    .single();
  if (error || !data) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error?.message ?? "Could not save the action.");
  // expiresAt is the stored expires_at, so the card can count down from the real expiry.
  return { actionId: String((data as { id: string }).id), preview, expiresAt };
}
