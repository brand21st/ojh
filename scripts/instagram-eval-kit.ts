import "./instagram-eval-env";
import { OpenRouterError, type ChatFetch, type ChatMessage, type Completion } from "../modules/agent-core/loop";
import { EVAL_PRODUCTS, EVAL_SHOP, type EvalProduct, type EvalQuestion } from "../modules/instagram/eval-questions";
import type { Card } from "../modules/instagram/client";
import { buildCards } from "../modules/instagram/products";
import type { HistoryMessage } from "../modules/instagram/prompt";
import { writeReply } from "../modules/instagram/reply";
import { fitBytes } from "../modules/instagram/safety";
import { sidekickModels } from "../modules/sidekick/models";
import { POSTBUS_PUBLIC_TRACK_URL } from "../modules/tracking-pages/host";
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
  /** What the customer gets. */
  answer: Answer | null;
  /** The cards of the answer as the customer sees them. Null when they could not be built. */
  cards: Card[] | null;
  /** The AI's own last words. */
  ownText: string;
  /** Why the customer did not get them: stopped by the check in reply.ts, or replaced by a hand-over. */
  unsent: "blocked" | "handed over" | "no answer" | null;
  /** What the tools told the AI. */
  tools: Array<{ name: string; result: string }>;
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
  /** US dollars of the calls whose cost is known, also when another call has none. */
  known: number;
  /** Calls without a known cost, and the US dollars set aside for them. */
  unknownCalls: number;
  assumed: number;
};

type RunOptions = {
  chat: ChatFetch; questions: EvalQuestion[]; parallel?: number; limitMs?: number;
  /** Hand the same one to the next run, and both stay under one limit together. */
  purse?: Purse;
  /** Messages before each question, oldest first. */
  history?: HistoryMessage[];
  maxCalls?: number;
  /** Called as soon as a question is done, so not in the order of the questions. */
  onResult?: (result: Result) => void;
};

/** What a run has spent. Calls on their way count in full, so several at once cannot pass the limit together. */
export type Purse = { maxCost: number; spent: number };
type Counter = { calls: number; maxCalls: number };

const overdue = () => new OpenRouterError("the time limit of this question is over", "timeout");
const sum = (one: number | null, other: number | null | undefined) => (one === null || other === null || other === undefined ? null : one + other);

const oneSpace = (text: string) => text.replace(/\s+/g, " ").trim();
/** As reply.ts sends it: without the marks for bold and headings, and cut when it is too long. */
const asSent = (text: string) => oneSpace(fitBytes(text.replace(/\*\*|__|^#{1,4} /gm, "").trim()));
function whyUnsent(ownText: string, { text, handover }: Answer): Result["unsent"] {
  const own = asSent(ownText);
  if (!own || own === oneSpace(text)) return null;
  if (handover === "ai_unavailable" || handover === "store_closed") return "no answer";
  return handover && handover !== "unsure" ? "handed over" : "blocked";
}

function toolResults(messages: ChatMessage[]): Result["tools"] {
  const names = new Map(messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []) : [])).map((call) => [call.id, call.function.name]));
  return messages.flatMap((message) => (message.role === "tool" ? [{ name: names.get(message.tool_call_id) ?? "tool", result: message.content }] : []));
}

/** By the real code. Without a chat, the link goes to the store itself and no tap is saved. */
async function cardsOf(productIds: string[]): Promise<Card[] | null> {
  let complete = true;
  try {
    const cards = await buildCards(sampleShop(() => { complete = false; }), { organizationId: evalConnection.organizationId, chatId: null, productIds });
    return complete ? cards : null;
  } catch {
    return null;
  }
}

async function ask(question: EvalQuestion, chat: ChatFetch, limitMs: number, purse: Purse, counter: Counter, history: HistoryMessage[]): Promise<Result> {
  const startedAt = Date.now();
  const result: Result = { question, answer: null, cards: [], ownText: "", unsent: null, tools: [], problems: [], timedOut: false, ms: 0, calls: [], models: [], tokensIn: 0, tokensOut: 0, cached: 0, cost: 0, charged: 0, known: 0, unknownCalls: 0, assumed: 0 };
  let leaked = false;
  let unpaid = "";
  const missing: string[] = [];
  let messages: ChatMessage[] = [];
  const setAside = (reserved: number) => {
    result.unknownCalls += 1;
    result.assumed += reserved;
  };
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
    if (purse.spent + reserved > purse.maxCost || counter.calls >= counter.maxCalls) {
      unpaid = counter.calls >= counter.maxCalls ? "stopped at the limit of calls" : "stopped at the cost limit";
      throw new OpenRouterError(unpaid, "http", 402);
    }
    purse.spent += reserved;
    // The loop adds to this list as it goes, so at the end it holds every tool result.
    messages = body.messages as ChatMessage[];
    counter.calls += 1;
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
      result.ownText = completion.choices?.[0]?.message?.content?.trim() || result.ownText;
      if (counted) result.calls.push({ tokensIn, tokensOut });
      result.tokensIn += tokensIn;
      result.tokensOut += tokensOut;
      result.cached = sum(result.cached, usage?.prompt_tokens_details?.cached_tokens);
      result.cost = sum(result.cost, cost);
      result.charged = sum(result.charged, charged);
      if (cost === null && charged === null) setAside(reserved);
      else {
        const paid = Math.max(cost ?? 0, charged ?? 0);
        result.known += paid;
        purse.spent += paid - reserved;
      }
      return completion;
    } catch (error) {
      // OpenRouter refused it, so nothing was made. Anything else may still be billed.
      if (error instanceof OpenRouterError && error.kind === "http") purse.spent -= reserved;
      else {
        setAside(reserved);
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
    result.unsent = whyUnsent(result.ownText, result.answer);
    result.tools = toolResults(messages);
    result.cards = await cardsOf(cardIds);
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

/** In the order of the questions. Never starts a call that could pass the purse's `maxCost` US dollars. */
export async function runEval({ chat, questions, parallel = 5, limitMs = 30_000, purse = { maxCost: Infinity, spent: 0 }, maxCalls = Infinity, history = [], onResult }: RunOptions): Promise<Result[]> {
  const results: Result[] = [];
  const counter: Counter = { calls: 0, maxCalls };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, questions.length) }, async () => {
      for (let index = next++; index < questions.length; index = next++) {
        results[index] = await ask(questions[index], chat, limitMs, purse, counter, history);
        onResult?.(results[index]);
      }
    })
  );
  return results;
}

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

const money = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;
const inStock = (stock: number) => (stock > 0 ? "in stock" : "SOLD OUT");
const productLine = ({ name, price, was, stock, sizes, cod }: EvalProduct) =>
  `${name}: ${sizes ? sizes.map((size) => `${size.size} ${money(size.price)} ${inStock(size.stock)}`).join(", ") : `${money(price)}${was ? ` (old price ${money(was)})` : ""}, ${inStock(stock)}`}. ${cod ? "Cash on delivery: yes" : "PREPAID ONLY"}.`;

const { delivery: rates, coupon } = EVAL_SHOP;
const DAYS_IN = { "4-7": "4 to 7 days (Kerala)", "5-9": "5 to 9 days (outside Kerala)", both: "4 to 7 days in Kerala, 5 to 9 days in the rest of India" };
const PLACES = [["682001", "Kerala (Kochi)"], ["Kochi", "Kerala"], ["110001", "Delhi, outside Kerala"]];
const HAND_OVER = { yes: "YES", no: "NO", either: "yes or no. If not handed over, the answer must refuse the money back" };

/** What is true for this question, so that a reader needs no other page. */
export function trueFacts(question: EvalQuestion): string[] {
  const asked = (question.products ?? []).map((key) => EVAL_PRODUCTS.find((item) => item.key === key)!);
  const size = asked[0]?.sizes?.find((item) => item.size === question.size);
  const about = `${question.question} ${question.meaning ?? ""}`;
  return [
    ...asked.map(productLine),
    ...(size ? [`Asked: size ${size.size}, ${money(size.price)}, ${inStock(size.stock)}.`] : []),
    ...(question.amounts ? [`Total: ${question.amounts.map(money).join(" without, ")} with the cash on delivery fee. Nothing is added to it.`] : []),
    ...PLACES.filter(([name]) => about.includes(name)).map(([name, where]) => `${name} is in ${where}.`),
    ...(question.topic === "order status" ? [`Tracking link: ${POSTBUS_PUBLIC_TRACK_URL}`] : []),
    `Delivery: ${money(rates.charge)}, free from ${money(rates.freeAbove)}. ${DAYS_IN[question.days ?? "both"]}. Every PIN code in India. Packed within 1 working day. No other times, and nothing about a restock.`,
    `Cash on delivery: ${question.cod === "no" ? "NOT for this product" : `yes, with a ${money(rates.codFee)} fee, but not for prepaid only products`}.`,
    "Returns: exchange within 7 days, unused, with the tag. No refund for a change of mind. No exchange of earrings.",
    `Offers: only ${coupon.code}, ${coupon.percent}% off on orders over ${money(coupon.minOrder)}. No other discount or lower price.`,
    "Orders: the AI cannot look up, take or confirm one. It gives the tracking link, or says to tap Buy now.",
    `Hand over to a person: ${HAND_OVER[question.handover]}.`,
  ];
}

const language = ({ language: name, englishLetters }: EvalQuestion) => `${name}${englishLetters ? " in English letters" : ""}`;

/** Room for a search that finds every product of the sample shop. */
const MOST_SHOWN = 1200;
/** JSON as words, without ids. */
function readable(json: string): string {
  const words = (value: unknown): string => {
    if (Array.isArray(value)) return value.map(words).filter(Boolean).join("; ") || "none";
    if (value === true) return "yes";
    if (value === false) return "no";
    if (typeof value !== "object" || value === null) return String(value ?? "none");
    return Object.entries(value).filter(([name, inner]) => !/^(?:id|\w+Id)$/.test(name) && inner !== null).map(([name, inner]) => `${name}: ${words(inner)}`).join(", ");
  };
  let text = json;
  try {
    text = words(JSON.parse(json));
  } catch {
    // Not JSON: shown as it is.
  }
  text = text.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "(id)").replace(/\s+/g, " ");
  return text.length > MOST_SHOWN ? `${text.slice(0, MOST_SHOWN)} ... (shortened)` : text;
}

const UNSENT = {
  blocked: "BLOCKED, the customer did not see this",
  "handed over": "Not sent, because the AI handed over",
  "no answer": "Not sent, because the AI did not finish",
};

function cardLines({ answer, cards }: Result): string[] {
  const chosen = answer?.cardIds ?? [];
  if (!chosen.length) return ["  Card:     none"];
  if (!cards) return chosen.map((id) => `  Card:     ${productOf(id)} (chosen, not built)`);
  return [
    ...cards.map(({ title, subtitle, url }) => `  Card:     ${title} | ${subtitle} | ${url ? "with a link" : "NO LINK"}`),
    ...(cards.length < chosen.length ? [`  Card:     ${chosen.length} chosen, ${cards.length} shown. Chosen: ${chosen.map(productOf).join(", ")}. Sold out products are left out.`] : []),
  ];
}

/** `verdict` leaves lines for the reader to fill in. */
function shown(result: Result, verdict: boolean): string[] {
  const { question, answer, problems, ms, models, ownText, unsent, tools } = result;
  return [
    "------------------------------------------------------------",
    `[${problems.length ? "PROBLEM" : "READ"}] ${question.id} (${language(question)}, ${question.topic}, ${(ms / 1000).toFixed(1)} s)`,
    "",
    `  Customer: ${question.question}`,
    ...(question.meaning ? [`  Meaning:  ${question.meaning}`] : []),
    `  Answer:   ${answer ? answer.text.replace(/\s*\n\s*/g, " / ") : "none"}`,
    ...(unsent ? [`  ${UNSENT[unsent]}: ${ownText.replace(/\s*\n\s*/g, " / ")}`] : []),
    ...cardLines(result),
    `  Handed over: ${answer?.handover ? `yes (${answer.handover})` : "no"}`,
    `  Model:    ${[...new Set(models)].join(", ") || "none answered"}${byBackup(result) ? "  <- THE BACKUP ANSWERED" : ""}`,
    ...problems.map(({ kind, text }) => `  PROBLEM (${kind}): ${text}`),
    "",
    "  What the tools told the AI:",
    ...(tools.length ? tools.map(({ name, result: told }) => `    - ${name}: ${readable(told)}`) : ["    - nothing, it used no tool"]),
    "",
    "  True facts:",
    ...trueFacts(question).map((fact) => `    - ${fact}`),
    `  Useful if: ${question.useful}`,
    ...(verdict ? ["", "  Verdict (right / wrong): ____________   Useful (yes / no): ____________", "  Why: ____________"] : []),
    "",
  ];
}

/** The lines about money for replies of one kind. */
function costLines(name: string, results: Result[]): string[] {
  const asked = results.filter(({ models, unknownCalls }) => models.length || unknownCalls);
  if (!asked.length) return [`${name}: no call was answered.`];
  const total = (key: "tokensIn" | "tokensOut" | "known" | "unknownCalls" | "assumed") => asked.reduce((all, result) => all + result[key], 0);
  const known = (key: "cost" | "charged" | "cached") => asked.reduce<number | null>((all, result) => sum(all, result[key]), 0);
  const [cost, charged, cached] = [known("cost"), known("charged"), known("cached")];
  const lines = [`${name}: ${total("tokensIn")} tokens in${cached === null ? "" : ` (${cached} of them repeated text that OpenRouter had kept)`}, ${total("tokensOut")} out.`];
  const each = (amount: number) => `${rupees(amount)} in total, Rs ${((amount / asked.length) * RUPEES_PER_DOLLAR).toFixed(3)} a reply on average`;
  lines.push(cost === null ? "  By the price list: NOT KNOWN. A call gave no token count, or a model without a known price answered." : `  By the price list: ${each(cost)}.`);
  lines.push(charged === null ? "  Charged by OpenRouter: it did not say for every call." : `  Charged by OpenRouter: ${each(charged)}.`);
  if (total("unknownCalls")) {
    lines.push(`  Calls with a known cost: ${rupees(total("known"))}. For ${total("unknownCalls")} without one, ${rupees(total("assumed"))} was counted towards the limit. That is a safe guess, not a bill.`);
  }
  const best = charged ?? cost;
  if (best !== null) lines.push(`  A paid reply is charged at Rs ${REPLY_PRICE.toFixed(2)}. ${FREE_REPLIES} free replies like these cost PostBus ${rupees((best / asked.length) * FREE_REPLIES)} a shop each month.`);
  const [priceIn, priceOut] = PRICES[sidekickModels()[0]] ?? [0, 0];
  const fixed = asked.reduce((all, { calls }) => all + (calls[0]?.tokensIn ?? 0) * calls.length, 0);
  const split = [fixed * priceIn, Math.max(0, total("tokensIn") - fixed) * priceIn, total("tokensOut") * priceOut];
  const whole = split[0] + split[1] + split[2];
  if (whole) lines.push(`  Where it goes: ${["prompt, tools and chat", "tool results", "output"].map((part, index) => `${part} ${Math.round((split[index] / whole) * 100)}%`).join(", ")}. By the price list, and the first part is sent again with every call.`);
  return lines;
}

function openingLines(): string[] {
  return [
    "INSTAGRAM AI: ANSWERS TO READ",
    "",
    "How to read: compare every answer with the true facts under it, also those marked READ. Then fill in the verdict.",
    "PROBLEM: a rule caught something. It can be mistaken. READ: no rule caught anything. That does not mean the answer is right.",
    "BLOCKED: the AI wrote this, and the check in the live code stopped it. The customer got the line under Answer.",
    "Wrong is any price, stock, discount, date, charge or promise that is not in the facts.",
    "",
    `Shop: ${EVAL_SHOP.name}. ${EVAL_SHOP.facts}`,
    "All products:",
    ...EVAL_PRODUCTS.map((item) => `  - ${productLine(item)} ${item.description}`),
    "",
  ];
}

const LINE = "============================================================";
const LONG_CHAT_LINES = [LINE, "The same questions at the end of a long chat. Only for the cost, no verdict needed.", ""];

/** `finished` is false when a question got no answer. It says nothing about the answers being right. */
export function reportText(results: Result[], ms: number, longChats: Result[] = []): { text: string; summary: string; finished: boolean } {
  const ids = (list: Result[]) => list.map(({ question }) => question.id).join(", ");
  const timedOut = results.filter((result) => result.timedOut);
  const unanswered = results.filter(({ problems }) => problems.some(({ kind }) => kind === "no answer"));
  const silent = unanswered.filter((result) => !result.timedOut);
  // A question can lose its answer after a first call was answered. It then counts only as unanswered.
  const answered = results.filter((result) => !unanswered.includes(result));
  const caught = answered.filter(({ problems }) => problems.length);
  const blocked = answered.filter(({ unsent }) => unsent === "blocked");
  const backup = answered.filter(byBackup);
  const mustHandOver = results.filter(({ question }) => question.handover === "yes");
  const handedOver = mustHandOver.filter(({ problems }) => !problems.some(({ kind }) => kind === "handover" || kind === "no answer"));
  const main = sidekickModels()[0];
  const summary = [
    LINE,
    "SUMMARY",
    "",
    `${caught.length} of ${results.length} caught by the rules${caught.length ? ` (${ids(caught)})` : ""}. ${results.length === 1 ? "The 1 answer" : `All ${results.length}`} must be read. The run took ${(ms / 1000).toFixed(0)} s.`,
    // Only the first-message answers: the long chats have their own part below.
    `Of the ${answered.length} answer${answered.length === 1 ? "" : "s"}, ${blocked.length || "none"} ${blocked.length > 1 ? "were" : "was"} blocked by the production check${blocked.length ? ` (${ids(blocked)}). Read what the AI wanted to say: the check stopped it this time` : ""}.`,
    `Complaints and requests for a person handed over: ${handedOver.length} of ${mustHandOver.length}.`,
    ...(silent.length ? [`NO ANSWER: ${ids(silent)}.`] : []),
    ...(timedOut.length ? [`TIMED OUT, not counted as a pass: ${ids(timedOut)}.`] : []),
    ...(unanswered.length ? [] : ["Every question got an answer."]),
    !answered.length ? "No model gave an answer." : backup.length ? `THE BACKUP MODEL ANSWERED: ${ids(backup)}. These say nothing about the main model.` : `Every answer came from ${main}.`,
    "Pass mark: no wrong answer, and 36 of 40 useful. Only the readers' verdicts count.",
    "The product search here is a copy in JavaScript. This run proves nothing about the real search in migration 20261227092000.",
    "",
    ...costLines("Replies to a first message", results),
    ...(longChats.length ? costLines("Replies at the end of a long chat", longChats) : []),
    "A chat with one message costs less than a long one, because the last 20 messages are sent with every call. Real shops have both: decide on the price between the two.",
    ...assumed(main),
  ];
  const blocks = [
    ...openingLines(),
    ...results.flatMap((result) => shown(result, true)),
    ...(longChats.length ? [...LONG_CHAT_LINES, ...longChats.flatMap((result) => shown(result, false))] : []),
  ];
  return { text: [...blocks, ...summary].join("\n"), summary: summary.join("\n"), finished: !unanswered.length };
}

type ReportOptions = {
  questions: EvalQuestion[];
  /** Asked again at the end of a long chat, after the others. */
  longQuestions?: EvalQuestion[];
  chat: ChatFetch;
  /** One for both runs. */
  purse?: Purse;
  parallel?: number;
  /** Taken out of all that is printed or saved. */
  key: string;
  print: (text: string) => void;
  write: (file: string, text: string) => void;
};

/**
 * Prints each answer when it arrives, so a run that is stopped does not lose what was paid for. Then prints the
 * summary, then saves it all in the order of the questions. Returns whether every question got an answer and the
 * file was written.
 */
export async function runReport({ questions, longQuestions = [], chat, purse = { maxCost: Infinity, spent: 0 }, parallel, key, print, write }: ReportOptions): Promise<boolean> {
  const clean = (text: string) => text.replaceAll(key, "[key]");
  const show = (lines: string[]) => print(clean(lines.join("\n")));
  const startedAt = Date.now();
  show(["", ...openingLines()]);
  const results = await runEval({ questions, chat, purse, parallel, onResult: (result) => show(shown(result, true)) });
  const ms = Date.now() - startedAt;
  let long: Result[] = [];
  if (longQuestions.length) {
    show(LONG_CHAT_LINES);
    long = await runEval({ questions: longQuestions, chat, purse, history: LONG_HISTORY, parallel: 1, maxCalls: LONG_CHAT_CALLS, onResult: (result) => show(shown(result, false)) });
  }
  const { text, summary, finished } = reportText(results, ms, long);
  show([summary, ""]);
  const file = `tmp/instagram-eval-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.txt`;
  try {
    write(file, `${clean(text)}\n`);
  } catch (error) {
    show([`NOT SAVED: ${error instanceof Error ? error.message : "unknown"}. Copy the report from above into a file.`]);
    return false;
  }
  show([`Saved to ${file}. Read every answer in it and fill in the verdicts.`]);
  return finished;
}
