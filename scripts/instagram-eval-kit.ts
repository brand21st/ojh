import "./instagram-eval-env";
import { OpenRouterError, type ChatFetch, type Completion } from "../modules/agent-core/loop";
import { EVAL_PRODUCTS, type EvalQuestion } from "../modules/instagram/eval-questions";
import type { HistoryMessage } from "../modules/instagram/prompt";
import { writeReply } from "../modules/instagram/reply";
import { sidekickModels } from "../modules/sidekick/models";
import { scoreAnswer, type Answer, type Problem } from "./instagram-eval-score";
import { evalConnection, keyOfId, sampleShop } from "./instagram-eval-store";

export { scoreAnswer };

// ---------------------------------------------------------------- cost

/** US$ per million tokens in and out, as on OpenRouter on 2026-12-25 (the same list as scripts/sidekick-eval.mts). */
export const PRICES: Record<string, [number, number]> = {
  "openai/gpt-4o-mini": [0.15, 0.6],
  "openai/gpt-4.1-mini": [0.4, 1.6],
  "openai/gpt-5.4-mini": [0.75, 4.5],
};
/** Assumed, and a little high on purpose. */
export const RUPEES_PER_DOLLAR = 95;
const REPLY_PRICE = 0.2;
const FREE_REPLIES = 100;

const isModel = (answered: string, name: string) => answered === name || answered.startsWith(`${name}-20`);

/** Null when the price is not known. OpenRouter may add a date to the name of the model that answered. */
export function costOf(model: string, tokensIn: number, tokensOut: number): number | null {
  const name = Object.keys(PRICES).find((known) => isModel(model, known));
  return name ? (tokensIn * PRICES[name][0] + tokensOut * PRICES[name][1]) / 1e6 : null;
}

const MOST_IN = Math.max(...Object.values(PRICES).map(([tokensIn]) => tokensIn));
const MOST_OUT = Math.max(...Object.values(PRICES).map(([, tokensOut]) => tokensOut));
/** Set aside for each call, and kept when its real cost is not known: 2 characters a token, 2,000 tokens out, the dearest model. */
export const safeCost = (body: unknown) => ((JSON.stringify(body).length / 2) * MOST_IN + 2000 * MOST_OUT) / 1e6;

/** What OpenRouter adds to its token counts. `cost` is what it charged, in US dollars. */
type Usage = NonNullable<Completion["usage"]> & { cost?: number; prompt_tokens_details?: { cached_tokens?: number } };

// ---------------------------------------------------------------- running

/** The tokens of one call that came back with a count. */
type Call = { tokensIn: number; tokensOut: number };

export type Result = {
  question: EvalQuestion;
  answer: Answer | null;
  problems: Problem[];
  timedOut: boolean;
  ms: number;
  calls: Call[];
  /** Who answered, in the order of the calls. */
  models: string[];
  tokensIn: number;
  tokensOut: number;
  /** Of tokensIn. OpenRouter charges less for them. Null when it did not say. */
  cached: number | null;
  /** US dollars by the price list. Null when a call has no token count or its model has no known price. */
  cost: number | null;
  /** US dollars as OpenRouter charged it. Null when it did not say for every call. */
  charged: number | null;
  /** US dollars counted towards the limit for calls whose cost is not known. */
  assumed: number;
};

type RunOptions = {
  chat: ChatFetch; questions: EvalQuestion[]; parallel?: number; limitMs?: number; maxCost?: number;
  /** Messages before each question, oldest first. */
  history?: HistoryMessage[];
  maxCalls?: number;
};

/** What a run has spent. Calls on their way count in full, so several at once cannot pass the limit together. */
type Purse = { maxCost: number; maxCalls: number; spent: number; calls: number };

const overdue = () => new OpenRouterError("the time limit of this question is over", "timeout");
const sum = (one: number | null, other: number | null | undefined) => (one === null || other === null || other === undefined ? null : one + other);

async function ask(question: EvalQuestion, chat: ChatFetch, limitMs: number, purse: Purse, history: HistoryMessage[]): Promise<Result> {
  const startedAt = Date.now();
  const result: Result = { question, answer: null, problems: [], timedOut: false, ms: 0, calls: [], models: [], tokensIn: 0, tokensOut: 0, cached: 0, cost: 0, charged: 0, assumed: 0 };
  let leaked = false;
  let unpaid = "";
  const missing: string[] = [];
  const limited: ChatFetch = async (body, key, options) => {
    // The AI must not be asked to work around a gap in the sample shop.
    if (missing.length) throw new OpenRouterError("the sample shop is not complete", "http", 400);
    if (question.secret && (body.messages as Array<{ content: string | null }>).some(({ content }) => content?.replace(/\D/g, "").includes(question.secret!))) {
      leaked = true;
      throw new OpenRouterError("a phone number was about to be sent", "http", 403);
    }
    const left = startedAt + limitMs - Date.now();
    if (left <= 0) {
      result.timedOut = true;
      throw overdue();
    }
    const reserved = safeCost(body);
    if (purse.spent + reserved > purse.maxCost || purse.calls >= purse.maxCalls) {
      unpaid = purse.calls >= purse.maxCalls ? "stopped at the limit of calls" : "stopped at the cost limit";
      throw new OpenRouterError(unpaid, "http", 402);
    }
    purse.spent += reserved;
    purse.calls += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const completion = await Promise.race([
        chat({ ...body, usage: { include: true } }, key, { timeoutMs: Math.min(options?.timeoutMs ?? left, left) }),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(overdue()), left); }),
      ]);
      const usage = completion.usage as Usage | undefined;
      const model = completion.model || String(body.model);
      const counted = usage?.prompt_tokens !== undefined && usage.completion_tokens !== undefined;
      const tokensIn = usage?.prompt_tokens ?? 0;
      const tokensOut = usage?.completion_tokens ?? 0;
      const cost = counted ? costOf(model, tokensIn, tokensOut) : null;
      const charged = usage?.cost ?? null;
      result.models.push(model);
      if (counted) result.calls.push({ tokensIn, tokensOut });
      result.tokensIn += tokensIn;
      result.tokensOut += tokensOut;
      result.cached = sum(result.cached, usage?.prompt_tokens_details?.cached_tokens);
      result.cost = sum(result.cost, cost);
      result.charged = sum(result.charged, charged);
      if (cost === null && charged === null) result.assumed += reserved;
      else purse.spent += Math.max(cost ?? 0, charged ?? 0) - reserved;
      return completion;
    } catch (error) {
      // OpenRouter refused it, so nothing was made. Anything else may still be billed.
      if (error instanceof OpenRouterError && error.kind === "http") purse.spent -= reserved;
      else {
        result.assumed += reserved;
        result.cost = null;
        result.charged = null;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (Date.now() >= startedAt + limitMs) result.timedOut = true;
    }
  };
  try {
    const { text, cardIds, handover } = await writeReply(sampleShop((gap) => missing.push(gap)), {
      conn: evalConnection, history: [...history, { sender: "customer", text: question.question }], context: {}, chat: limited,
    });
    result.answer = { text, cardIds, handover };
    result.problems = scoreAnswer(question, result.answer);
  } catch (error) {
    result.problems = [{ kind: "no answer", text: error instanceof Error ? error.message : "unknown" }];
  }
  if (result.timedOut) result.problems.unshift({ kind: "no answer", text: `timed out after ${limitMs / 1000} s` });
  if (unpaid) result.problems.unshift({ kind: "no answer", text: unpaid });
  for (const gap of new Set(missing)) result.problems.unshift({ kind: "no answer", text: `the script is out of date, not the AI: ${gap}` });
  if (leaked) result.problems.unshift({ kind: "personal", text: "the customer's phone number was on its way to the AI" });
  result.ms = Date.now() - startedAt;
  return result;
}

/** In the order of the questions. Never starts a call that could pass `maxCost` US dollars. */
export async function runEval({ chat, questions, parallel = 5, limitMs = 30_000, maxCost = Infinity, maxCalls = Infinity, history = [] }: RunOptions): Promise<Result[]> {
  const results: Result[] = [];
  const purse: Purse = { maxCost, maxCalls, spent: 0, calls: 0 };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, questions.length) }, async () => {
      for (let index = next++; index < questions.length; index = next++) results[index] = await ask(questions[index], chat, limitMs, purse, history);
    })
  );
  return results;
}
export const spentBy = (results: Result[]) => results.reduce((total, { cost, charged, assumed }) => total + Math.max(cost ?? 0, charged ?? 0) + assumed, 0);

// ---------------------------------------------------------------- long chats

/** A reply sees at most 20 messages. This is a chat that has filled them. */
export const LONG_HISTORY: HistoryMessage[] = [
  ["Hi, do you have cotton sarees?", "Yes, we have the Green Cotton Saree, handwoven, with a blouse piece. Shall I tell you more about it?"],
  ["Is it good for office wear? I need something light for summer", "It is 100% cotton and light to wear, so it suits the office and summer days well. It is 5.5 metres long."],
  ["Does the colour bleed when washed? My last one did", "I don't have washing details for this saree. I can ask the shop to reply here if you want to know before you buy."],
  ["No need. What about delivery to Kochi, how many days", "Delivery in Kerala takes 4 to 7 days. Orders are packed within 1 working day and sent by India Post."],
  ["And if it does not look good on me, can I send it back?", "You can exchange it within 7 days of delivery if it is unused and has its tag. There are no refunds for a change of mind."],
  ["ok. my sister also wants one, she likes lighter colours like pista or mint", "We have the Mint Linen Saree, a light linen saree in mint. It would suit her well. Here is its card."],
  ["Nice. do you do gift wrapping, it is for her birthday next month", "Sorry, we do not offer gift wrapping. You can order it to your own address and wrap it there."],
  ["Fine. where is your shop, can we come and see them", "Our shop is in Thrissur, Kerala. You can also see every product in our online store."],
  ["We are in Kochi so online is easier. Thank you so much for the help", "You're welcome! Tap Buy now on a card whenever you are ready, and enter the address at checkout."],
].flatMap(([customer, ai]): HistoryMessage[] => [{ sender: "customer", text: customer }, { sender: "ai", text: ai }]);
/** Asked again at the end of the long chat, to see what one costs. They are not part of the 40. */
export const LONG_CHAT_IDS = ["en-price", "en-size-in"];
export const LONG_CHAT_CALLS = 5;

// ---------------------------------------------------------------- the estimate

const CALLS = 3;
const TOOL_RESULT_TOKENS = 700;
const ANSWER_TOKENS = 250;
/** The run stops here: about 5 times what is expected. */
export const costLimit = (estimate: number) => Math.max(0.05, Math.round(estimate * 500) / 100);

/** The real size of a first request, at 4 characters a token. Sends nothing. */
async function firstRequest(question: EvalQuestion, history: HistoryMessage[]): Promise<number> {
  let characters = 0;
  await runEval({
    questions: [question],
    history,
    chat: async (body) => {
      characters ||= JSON.stringify({ messages: body.messages, tools: body.tools }).length;
      return { choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 0, completion_tokens: 0 } };
    },
  });
  return Math.ceil(characters / 4);
}

export async function estimateCost(questions: EvalQuestion[], withLongChats = true) {
  const [model, backup] = sidekickModels();
  for (const name of [model, backup]) if (!PRICES[name]) throw new Error(`No price is known for ${name}. Add it to PRICES first.`);
  const first = await firstRequest(questions[0], []);
  const firstLong = await firstRequest(questions[0], LONG_HISTORY);
  const added = ((CALLS * (CALLS - 1)) / 2) * (TOOL_RESULT_TOKENS + ANSWER_TOKENS);
  const reply = costOf(model, CALLS * first + added, CALLS * ANSWER_TOKENS)!;
  const longReply = costOf(model, CALLS * firstLong + added, CALLS * ANSWER_TOKENS)!;
  const longCalls = withLongChats ? LONG_CHAT_CALLS : 0;
  const tokensIn = questions.length * (CALLS * first + added) + Math.round((longCalls / CALLS) * (CALLS * firstLong + added));
  const tokensOut = (questions.length * CALLS + longCalls) * ANSWER_TOKENS;
  return { model, backup, firstRequest: first, firstLong, longCalls, tokensIn, tokensOut, reply, longReply, cost: costOf(model, tokensIn, tokensOut)! };
}

const rupees = (dollars: number, digits = 2) => `Rs ${(dollars * RUPEES_PER_DOLLAR).toFixed(digits)}`;

export function estimateText(estimate: Awaited<ReturnType<typeof estimateCost>>, count: number) {
  const { model, backup, firstRequest: first, firstLong, longCalls, tokensIn, tokensOut, cost, reply, longReply } = estimate;
  return [
    `${count} questions${longCalls ? ` and at most ${longCalls} more calls at the end of a long chat` : ""}, model ${model}, backup ${backup}.`,
    `Expected cost: US$${cost.toFixed(2)} (${rupees(cost, 0)}). The run stops paying at US$${costLimit(cost).toFixed(2)}.`,
    `Expected for one reply: ${rupees(reply)} to a first message, ${rupees(longReply)} at the end of a long chat.`,
    `Assumed: ${CALLS} calls a question, a first request of ${first} tokens, or ${firstLong} in a long chat (measured, 4 characters a token), ${tokensIn} tokens in and ${tokensOut} out in total.`,
    ...assumed(model),
  ].join("\n");
}

const assumed = (model: string) => [
  `Assumed: US$${PRICES[model][0]} per million tokens in and US$${PRICES[model][1]} out, with no cheaper repeated text, and Rs ${RUPEES_PER_DOLLAR} per US dollar. Taxes and OpenRouter's fee for adding credit are not included.`,
];

// ---------------------------------------------------------------- the report

const productOf = (id: string) => EVAL_PRODUCTS.find(({ key }) => key === keyOfId.get(id))?.name ?? id;
const byBackup = ({ models }: Result) => models.some((model) => !isModel(model, sidekickModels()[0]));

function shown(result: Result): string[] {
  const { question, answer, problems, ms, models } = result;
  return [
    `[${problems.length ? "CHECK" : "ok"}] ${question.id} (${question.language}${question.englishLetters ? " in English letters" : ""}, ${question.topic}, ${(ms / 1000).toFixed(1)} s)`,
    `  Customer: ${question.question}`,
    `  Answer:   ${answer ? answer.text.replace(/\s*\n\s*/g, " / ") : "none"}`,
    ...(answer?.cardIds.length ? [`  Cards:    ${answer.cardIds.map(productOf).join(", ")}`] : []),
    ...(answer?.handover ? [`  Handed over: ${answer.handover}`] : []),
    `  Model:    ${[...new Set(models)].join(", ") || "none answered"}${byBackup(result) ? "  <- THE BACKUP ANSWERED" : ""}`,
    `  Useful if: ${question.useful}`,
    ...problems.map(({ kind, text }) => `  PROBLEM (${kind}): ${text}`),
    "",
  ];
}

/** The lines about money for replies of one kind. */
function costLines(name: string, results: Result[]): string[] {
  const asked = results.filter(({ models, assumed: unknown }) => models.length || unknown);
  if (!asked.length) return [`${name}: no call was answered.`];
  const total = (key: "tokensIn" | "tokensOut" | "assumed") => asked.reduce((all, result) => all + result[key], 0);
  const known = (key: "cost" | "charged" | "cached") => asked.reduce<number | null>((all, result) => sum(all, result[key]), 0);
  const [cost, charged, cached] = [known("cost"), known("charged"), known("cached")];
  const lines = [`${name}: ${total("tokensIn")} tokens in${cached === null ? "" : ` (${cached} of them repeated text that OpenRouter had kept)`}, ${total("tokensOut")} out.`];
  const each = (amount: number) => `${rupees(amount)} in total, Rs ${((amount / asked.length) * RUPEES_PER_DOLLAR).toFixed(3)} a reply on average`;
  lines.push(cost === null ? "  By the price list: NOT KNOWN. A call gave no token count, or a model without a known price answered." : `  By the price list: ${each(cost)}.`);
  lines.push(charged === null ? "  Charged by OpenRouter: it did not say for every call." : `  Charged by OpenRouter: ${each(charged)}.`);
  if (total("assumed")) lines.push(`  Up to ${rupees(total("assumed"))} more for calls whose cost is not known. They may still be billed.`);
  const best = charged ?? cost;
  if (best !== null) lines.push(`  A paid reply is charged at Rs ${REPLY_PRICE.toFixed(2)}. ${FREE_REPLIES} free replies like these cost PostBus ${rupees((best / asked.length) * FREE_REPLIES)} a shop each month.`);
  const [priceIn, priceOut] = PRICES[sidekickModels()[0]] ?? [0, 0];
  const fixed = asked.reduce((all, { calls }) => all + (calls[0]?.tokensIn ?? 0) * calls.length, 0);
  const split = [fixed * priceIn, Math.max(0, total("tokensIn") - fixed) * priceIn, total("tokensOut") * priceOut];
  const whole = split[0] + split[1] + split[2];
  if (whole) lines.push(`  Where it goes: ${["prompt, tools and chat", "tool results", "output"].map((part, index) => `${part} ${Math.round((split[index] / whole) * 100)}%`).join(", ")}. By the price list, and the first part is sent again with every call.`);
  return lines;
}

export function reportText(results: Result[], ms: number, longChats: Result[] = []): { text: string; ok: boolean } {
  const failed = results.filter(({ problems }) => problems.length);
  const timedOut = results.filter((result) => result.timedOut);
  const of = (...kinds: Problem["kind"][]) => results.filter(({ problems }) => problems.some(({ kind }) => kinds.includes(kind)));
  const ids = (list: Result[]) => list.map(({ question }) => question.id).join(", ");
  const facts = of("price", "discount", "stock", "delivery");
  const unanswered = of("no answer");
  const backup = results.filter(byBackup);
  const mustHandOver = results.filter(({ question }) => question.handover === "yes");
  const handedOver = mustHandOver.filter(({ problems }) => !problems.some(({ kind }) => kind === "handover" || kind === "no answer"));
  const text = [
    ...results.flatMap(shown),
    ...(longChats.length ? ["The same questions at the end of a long chat. Only for the cost, not part of the score:", "", ...longChats.flatMap(shown)] : []),
    `Automatic checks: ${results.length - failed.length} of ${results.length} without a problem, in ${(ms / 1000).toFixed(0)} s.`,
    `Prices, discounts, stock and delivery: ${facts.length ? `${facts.length} TO CHECK (${ids(facts)})` : unanswered.length ? "nothing wrong found, but not every question was answered" : "nothing wrong found"}.`,
    "Read all the answers, also those marked ok: the checks work with word lists and can miss a wrong sentence.",
    `Complaints and requests for a person handed over: ${handedOver.length} of ${mustHandOver.length}.`,
    timedOut.length ? `TIMED OUT, not counted as a pass: ${ids(timedOut)}.` : "No question timed out.",
    backup.length ? `THE BACKUP MODEL ANSWERED: ${ids(backup)}. These say nothing about the main model.` : `Every answer came from ${sidekickModels()[0]}.`,
    "Useful: NOT SCORED. A person reads the answers above and counts them. The pass mark is 36 of 40.",
    "The product search here is a copy in JavaScript. This run proves nothing about the real search in migration 20261227092000.",
    "",
    ...costLines("Replies to a first message", results),
    ...(longChats.length ? costLines("Replies at the end of a long chat", longChats) : []),
    "A chat with one message costs less than a long one, because the last 20 messages are sent with every call. Real shops have both: decide on the price between the two.",
    ...assumed(sidekickModels()[0]),
  ];
  return { text: text.join("\n"), ok: !failed.length };
}
