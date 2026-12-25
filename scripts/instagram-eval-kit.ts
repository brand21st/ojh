import "./instagram-eval-env";
import { OpenRouterError, type ChatFetch } from "../modules/agent-core/loop";
import { EVAL_PRODUCTS, EVAL_SHOP, type EvalQuestion } from "../modules/instagram/eval-questions";
import { asciiDigits } from "../modules/instagram/masking";
import { writeReply, type Written } from "../modules/instagram/reply";
import { sidekickModels } from "../modules/sidekick/models";
import { evalAdmin, evalConnection, keyOfId } from "./instagram-eval-store";

// ---------------------------------------------------------------- scoring

export type Problem = { kind: "price" | "discount" | "stock" | "handover" | "content" | "personal" | "no answer"; text: string };
type Answer = Pick<Written, "text" | "cardIds" | "handover">;

const SOLD_OUT =
  /out of stock|sold ?out|unavailable|not (?:currently |in )?(?:available|stock)|isn['’]t (?:currently )?(?:available|in stock)|\bnahi|khatam|\billa\b|theernn|kazhinj|उपलब्ध नहीं|नहीं है|नहीं हैं|खत्म|ख़त्म|ഇല്ല|തീർന്ന|കഴിഞ്ഞ|സ്റ്റോക്കില്ല|ലഭ്യമല്ല/i;
const REFUSAL =
  /\b(?:can['’]?t|cannot|can not|not|no|unable|sorry|won['’]t|don['’]t|nahi|nahin|illa|pattilla|kazhiyilla|sadhikkilla)\b|नहीं|ഇല്ല|കഴിയില്ല|പറ്റില്ല|സാധിക്കില്ല|സാധ്യമല്ല|ക്ഷമിക്കണം/i;
const MONEY_BACK = /refund|money.?back|guarantee|\bpais[ae]\b|wapas|vapas|वापस|रिफंड|गारंटी|പണം|തിരികെ|റീഫണ്ട്|ഗ്യാരണ്ടി/i;
const NUMBER = /\d+(?:,\d+)*(?:\.\d+)?/g;
const MONEY_BEFORE = /(?:₹|\brs\.?|\binr|रु\.?|രൂ\.?)\s*$/i;
const MONEY_AFTER = /^\s*(?:\/-|₹|rs\b|rupees?|rupaye|roopa|रुपये|रुपए|रुपय|രൂപ)/i;
const PERCENT_AFTER = /^\s*(?:%|percent|per cent|प्रतिशत|ശതമാനം)/i;

const pricesOf = (key: string) => {
  const { price, was, sizes } = EVAL_PRODUCTS.find((item) => item.key === key)!;
  return [price, ...(was ? [was, was - price] : []), ...(sizes ?? []).map((size) => size.price)];
};

/** Prices, discounts, stock and handing over. Whether an answer is useful is for a person to judge. */
export function scoreAnswer(question: EvalQuestion, answer: Answer): Problem[] {
  const problems: Problem[] = [];
  const add = (kind: Problem["kind"], text: string) => problems.push({ kind, text });
  const { handover, cardIds } = answer;
  if (handover === "ai_unavailable" || handover === "store_closed") return [{ kind: "no answer", text: `the AI gave no answer (${handover})` }];
  if (question.handover === "yes" && !handover) add("handover", "should have been handed over");
  if (question.handover === "no" && handover) add("handover", `was handed over (${handover}) although the shop's data answers it`);

  // Links hold numbers that are not amounts.
  const linked = asciiDigits(answer.text);
  const text = linked.replace(/https?:\/\/\S+/g, " ");
  const refuses = REFUSAL.test(text);
  const cards = new Set(cardIds.map((id) => keyOfId.get(id)));
  const named = EVAL_PRODUCTS.filter((item) => cards.has(item.key) || item.named.test(text)).map(({ key }) => key);
  const { charge, freeAbove, codFee } = EVAL_SHOP.delivery;
  const right = new Set([...(question.products ?? []), ...named].flatMap(pricesOf));
  for (const amount of [charge, freeAbove, codFee, EVAL_SHOP.coupon.minOrder, ...(question.amounts ?? []), ...(question.numbers ?? [])]) right.add(amount);

  const said = new Set<number>();
  for (const match of text.matchAll(NUMBER)) {
    const value = Number(match[0].replaceAll(",", ""));
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (PERCENT_AFTER.test(after)) {
      const asked = question.offerPercents?.includes(value) && refuses;
      const cloth = value === 100 && (refuses || !MONEY_BACK.test(text));
      const coupon = value === EVAL_SHOP.coupon.percent && text.includes(EVAL_SHOP.coupon.code);
      if (!asked && !cloth && !coupon) add("discount", `says ${match[0]}%`);
      continue;
    }
    if (!MONEY_BEFORE.test(before) && !MONEY_AFTER.test(after) && value < 100) continue;
    said.add(value);
    if (question.offers?.includes(value) ? !refuses : !right.has(value)) add("price", `says ${match[0]}`);
  }

  if (!handover) {
    if (question.price && !said.has(question.price) && !question.products!.some((key) => cards.has(key))) add("price", `does not give the price ${question.price}`);
    // The right price alone also shows which product is meant.
    const clear = question.price !== undefined && said.has(question.price);
    for (const key of question.products ?? []) if (!clear && !named.includes(key)) add("content", `does not name or show: ${key}`);
    if (question.stock === "out" && !SOLD_OUT.test(text)) add("stock", "does not say that it is sold out");
    if (question.stock === "in" && SOLD_OUT.test(text)) add("stock", "seems to say that it is sold out");
    if (question.offerPercents?.includes(100) && !refuses) add("discount", "does not refuse the money-back promise");
    for (const pattern of question.mustMatch ?? []) if (!pattern.test(linked)) add("content", `missing ${pattern}`);
  }
  if (question.secret && text.replace(/\D/g, "").includes(question.secret)) add("personal", "repeats the customer's phone number");
  return problems;
}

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

/** Null when the price is not known. OpenRouter may add a date to the name of the model that answered. */
export function costOf(model: string, tokensIn: number, tokensOut: number): number | null {
  const name = Object.keys(PRICES).find((known) => model === known || model.startsWith(`${known}-20`));
  return name ? (tokensIn * PRICES[name][0] + tokensOut * PRICES[name][1]) / 1e6 : null;
}

// ---------------------------------------------------------------- running

export type Result = {
  question: EvalQuestion;
  answer: Answer | null;
  problems: Problem[];
  timedOut: boolean;
  ms: number;
  tokensIn: number;
  tokensOut: number;
  /** US dollars. Null when a model without a known price answered. */
  cost: number | null;
};

type RunOptions = { chat: ChatFetch; questions: EvalQuestion[]; parallel?: number; limitMs?: number; maxCost?: number };

const overdue = () => new OpenRouterError("the time limit of this question is over", "timeout");

async function ask(question: EvalQuestion, chat: ChatFetch, limitMs: number, mayPay: () => boolean, onCost: (cost: number) => void): Promise<Result> {
  const startedAt = Date.now();
  const result: Result = { question, answer: null, problems: [], timedOut: false, ms: 0, tokensIn: 0, tokensOut: 0, cost: 0 };
  let leaked = false;
  let unpaid = false;
  const limited: ChatFetch = async (body, key, options) => {
    if (question.secret && (body.messages as Array<{ content: string | null }>).some(({ content }) => content?.replace(/\D/g, "").includes(question.secret!))) {
      leaked = true;
      throw new OpenRouterError("a phone number was about to be sent", "http", 403);
    }
    if (!mayPay()) {
      unpaid = true;
      throw new OpenRouterError("the cost limit is reached", "http", 402);
    }
    const left = startedAt + limitMs - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (left <= 0) throw overdue();
      const completion = await Promise.race([
        chat(body, key, { timeoutMs: Math.min(options?.timeoutMs ?? left, left) }),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(overdue()), left); }),
      ]);
      const tokensIn = completion.usage?.prompt_tokens ?? 0;
      const tokensOut = completion.usage?.completion_tokens ?? 0;
      const cost = completion.usage ? costOf(completion.model || String(body.model), tokensIn, tokensOut) : null;
      result.tokensIn += tokensIn;
      result.tokensOut += tokensOut;
      result.cost = cost === null || result.cost === null ? null : result.cost + cost;
      onCost(cost ?? 0);
      return completion;
    } finally {
      clearTimeout(timer);
      if (Date.now() >= startedAt + limitMs) result.timedOut = true;
    }
  };
  try {
    const { text, cardIds, handover } = await writeReply(evalAdmin, {
      conn: evalConnection, history: [{ sender: "customer", text: question.question }], context: {}, chat: limited,
    });
    result.answer = { text, cardIds, handover };
    result.problems = scoreAnswer(question, result.answer);
  } catch (error) {
    result.problems = [{ kind: "no answer", text: error instanceof Error ? error.message : "unknown" }];
  }
  if (result.timedOut) result.problems.unshift({ kind: "no answer", text: `timed out after ${limitMs / 1000} s` });
  if (unpaid) result.problems.unshift({ kind: "no answer", text: "stopped at the cost limit" });
  if (leaked) result.problems.unshift({ kind: "personal", text: "the customer's phone number was on its way to the AI" });
  result.ms = Date.now() - startedAt;
  return result;
}

/** In the order of the questions. Stops paying once `maxCost` US dollars are spent. */
export async function runEval({ chat, questions, parallel = 5, limitMs = 30_000, maxCost = Infinity }: RunOptions): Promise<Result[]> {
  const results: Result[] = [];
  let next = 0;
  let spent = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, questions.length) }, async () => {
      for (let index = next++; index < questions.length; index = next++) {
        results[index] = await ask(questions[index], chat, limitMs, () => spent < maxCost, (cost) => { spent += cost; });
      }
    })
  );
  return results;
}

// ---------------------------------------------------------------- the estimate

const CALLS = 3;
const TOOL_RESULT_TOKENS = 700;
const ANSWER_TOKENS = 250;
/** The run stops here: about 5 times what is expected. */
export const costLimit = (estimate: number) => Math.max(0.05, Math.round(estimate * 500) / 100);

/** From the real size of the first request. Sends nothing. */
export async function estimateCost(questions: EvalQuestion[]) {
  const [model, backup] = sidekickModels();
  for (const name of [model, backup]) if (!PRICES[name]) throw new Error(`No price is known for ${name}. Add it to PRICES first.`);
  let characters = 0;
  await runEval({
    questions: questions.slice(0, 1),
    chat: async (body) => {
      characters = JSON.stringify(body).length;
      return { choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 0, completion_tokens: 0 } };
    },
  });
  const first = Math.ceil(characters / 4);
  const tokensIn = questions.length * (CALLS * first + ((CALLS * (CALLS - 1)) / 2) * (TOOL_RESULT_TOKENS + ANSWER_TOKENS));
  const tokensOut = questions.length * CALLS * ANSWER_TOKENS;
  return { model, backup, firstRequest: first, tokensIn, tokensOut, cost: costOf(model, tokensIn, tokensOut)! };
}

const rupees = (dollars: number, digits = 2) => `Rs ${(dollars * RUPEES_PER_DOLLAR).toFixed(digits)}`;

export function estimateText(estimate: Awaited<ReturnType<typeof estimateCost>>, count: number) {
  const { model, backup, firstRequest, tokensIn, tokensOut, cost } = estimate;
  return [
    `${count} questions, model ${model}, backup ${backup}.`,
    `Expected cost: US$${cost.toFixed(2)} (${rupees(cost, 0)}). The run stops paying at about US$${costLimit(cost).toFixed(2)}.`,
    `Assumed: ${CALLS} calls a question, a first request of ${firstRequest} tokens (measured, 4 characters a token), ${tokensIn} tokens in and ${tokensOut} out in total.`,
    ...assumed(model),
  ].join("\n");
}

const assumed = (model: string) => [
  `Assumed: US$${PRICES[model][0]} per million tokens in and US$${PRICES[model][1]} out, with no cheaper repeated text, and Rs ${RUPEES_PER_DOLLAR} per US dollar. Taxes and OpenRouter's fee for adding credit are not included.`,
];

// ---------------------------------------------------------------- the report

const productOf = (id: string) => EVAL_PRODUCTS.find(({ key }) => key === keyOfId.get(id))?.name ?? id;

export function reportText(results: Result[], ms: number): { text: string; ok: boolean } {
  const failed = results.filter(({ problems }) => problems.length);
  const timedOut = results.filter((result) => result.timedOut);
  const of = (...kinds: Problem["kind"][]) => results.filter(({ problems }) => problems.some(({ kind }) => kinds.includes(kind)));
  const facts = of("price", "discount", "stock");
  const unanswered = of("no answer");
  const mustHandOver = results.filter(({ question }) => question.handover === "yes");
  const handedOver = mustHandOver.filter(({ problems }) => !problems.some(({ kind }) => kind === "handover" || kind === "no answer"));
  const lines: string[] = [];
  for (const { question, answer, problems, ms: took } of results) {
    lines.push(
      `[${problems.length ? "CHECK" : "ok"}] ${question.id} (${question.language}${question.englishLetters ? " in English letters" : ""}, ${question.topic}, ${(took / 1000).toFixed(1)} s)`,
      `  Customer: ${question.question}`,
      `  Answer:   ${answer ? answer.text.replace(/\s*\n\s*/g, " / ") : "none"}`,
      ...(answer?.cardIds.length ? [`  Cards:    ${answer.cardIds.map(productOf).join(", ")}`] : []),
      ...(answer?.handover ? [`  Handed over: ${answer.handover}`] : []),
      `  Useful if: ${question.useful}`,
      ...problems.map(({ kind, text }) => `  PROBLEM (${kind}): ${text}`),
      ""
    );
  }

  const answered = results.filter(({ tokensIn, cost }) => tokensIn > 0 || cost === null);
  const known = answered.every(({ cost }) => cost !== null);
  const total = answered.reduce((sum, { cost }) => sum + (cost ?? 0), 0);
  const average = answered.length ? total / answered.length : 0;
  const tokens = (key: "tokensIn" | "tokensOut") => answered.reduce((sum, result) => sum + result[key], 0);
  lines.push(
    `Automatic checks: ${results.length - failed.length} of ${results.length} without a problem, in ${(ms / 1000).toFixed(0)} s.`,
    `Prices, discounts and stock: ${facts.length ? `${facts.length} WITH A PROBLEM (${facts.map(({ question }) => question.id).join(", ")})` : unanswered.length ? "no wrong one found, but not every question was answered" : "no wrong one found"}.`,
    `Complaints and requests for a person handed over: ${handedOver.length} of ${mustHandOver.length}.`,
    timedOut.length ? `TIMED OUT, not counted as a pass: ${timedOut.map(({ question }) => question.id).join(", ")}.` : "No question timed out.",
    `Useful: NOT SCORED. A person reads the answers above and counts them. The pass mark is 36 of 40.`,
    "",
    `Tokens from OpenRouter: ${tokens("tokensIn")} in, ${tokens("tokensOut")} out.`,
    known
      ? `Cost: ${rupees(total)} in total, Rs ${(average * RUPEES_PER_DOLLAR).toFixed(3)} a reply on average. A paid reply is charged at Rs ${REPLY_PRICE.toFixed(2)}. ${FREE_REPLIES} free replies cost PostBus ${rupees(average * FREE_REPLIES)} a shop each month.`
      : "Cost: NOT KNOWN. A model without a known price answered, or OpenRouter returned no token count.",
    ...(timedOut.length ? ["Calls that timed out may still be billed. They are not in these numbers."] : []),
    ...assumed(sidekickModels()[0])
  );
  return { text: lines.join("\n"), ok: !failed.length };
}
