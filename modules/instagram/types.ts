/** Who answers a chat: the AI, nobody for now (seller joined), or the seller must step in. */
export type AiState = "on" | "paused" | "needs_you";

export type Sender = "customer" | "ai" | "rule" | "seller";

/** "unknown" means Instagram gave no clear answer. Such a message is never sent again. */
export type SendStatus = "received" | "sending" | "sent" | "failed" | "unknown";
