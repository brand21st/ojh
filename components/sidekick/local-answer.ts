import type { SidekickActionPreview } from "@/components/sidekick/action-card";
import type { SidekickMessage } from "@/components/sidekick/message-list";

/** A proposal card as POST sidekick/ask returns it. */
export type AskedAction = { actionId: string; kind: string; preview: SidekickActionPreview; expiresAt: string | null };

/**
 * The answer an ask returned, kept on the client in case the server could not save it (the ask
 * route logs a failed save and still returns the answer). Shown until the saved thread has it.
 */
export type LocalAnswer = { threadId: string; answer: string; actions: AskedAction[]; createdAt: string };

function textOf(message: SidekickMessage) {
  return message.role === "action" ? undefined : message.content.text;
}

/** Whether the saved messages already hold this answer (or one of its cards) after the latest question. */
function saved(messages: SidekickMessage[], local: LocalAnswer) {
  let lastUser = -1;
  messages.forEach((message, index) => {
    if (message.role === "user") lastUser = index;
  });
  const cardIds = new Set(local.actions.map((action) => action.actionId));
  return messages.slice(lastUser + 1).some((message) =>
    message.role === "action"
      ? cardIds.has(message.content.actionId)
      : message.role === "assistant" && textOf(message) === local.answer
  );
}

/** The thread's messages, plus the answer and its cards as transient messages if they were not saved. */
export function withLocalAnswer(messages: SidekickMessage[], local: LocalAnswer | null, threadId: string | null) {
  if (!local || local.threadId !== threadId || (!local.answer && !local.actions.length) || saved(messages, local)) return messages;
  const transient: SidekickMessage[] = [
    ...(local.answer
      ? [{ id: `local-answer-${local.createdAt}`, role: "assistant" as const, content: { text: local.answer }, createdAt: local.createdAt }]
      : []),
    ...local.actions.map(
      (action): SidekickMessage => ({
        id: `local-action-${action.actionId}`,
        role: "action",
        content: {
          actionId: action.actionId,
          kind: action.kind,
          preview: action.preview,
          status: "pending",
          result: null,
          expiresAt: action.expiresAt,
        },
        createdAt: local.createdAt,
      })
    ),
  ];
  return [...messages, ...transient];
}
