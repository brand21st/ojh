import type { ActionKind, ActionPreview } from "@/modules/sidekick/actions/store";

/** Outcome of a confirmed Sidekick action, as stored on the pending action and shown on its card. */
export type ActionResult = {
  message: string;
  applied: string[];
  skipped: Array<{ label: string; reason: string }>;
};

/**
 * sidekick_messages.content for role 'user'. requestId is the browser's id for the question, shared
 * by its answer and cards; startedAt and failedAt tell a repeat whether the last run is over.
 */
export type UserMessageContent = { text: string; requestId?: string; startedAt?: string; failedAt?: string };

/** sidekick_messages.content for role 'assistant'. */
export type AssistantMessageContent = { text: string; requestId?: string };

/** sidekick_messages.content for role 'action': written after each confirm or cancel. */
export type ActionMessageContent = {
  actionId: string;
  kind: ActionKind;
  status: "done" | "failed" | "cancelled";
  result: ActionResult | null;
};

/**
 * sidekick_messages.content for role 'action': the card stored when Sidekick proposes an action.
 * Stored as 'pending'; readers take the live status from sidekick_pending_actions.
 */
export type PendingCardContent = {
  actionId: string;
  kind: ActionKind;
  status: "pending";
  preview: ActionPreview;
  requestId?: string;
};

/** Live status of a proposed action; 'expired' covers a pending row past its expiry. */
export type CardStatus = "pending" | "running" | "done" | "failed" | "cancelled" | "expired";

/** A proposal card as getThread returns it: the stored card with its current status and result. */
export type ActionCard = Omit<PendingCardContent, "status"> & {
  status: CardStatus;
  result: ActionResult | null;
  /** sidekick_pending_actions.expires_at; null when the action row is gone. */
  expiresAt: string | null;
};

/** sidekick_messages.content for role 'admin': a PostBus team reply on a ticket. */
export type AdminMessageContent = { text: string };
