import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { costLimit, costOf, estimateCost, estimateText, LONG_CHAT_CALLS, LONG_HISTORY, reportText, runEval, runReport, safeCost, trueFacts, type Purse, type Result } from "./instagram-eval-kit";
import { OpenRouterError, type ChatFetch } from "../modules/agent-core/loop";
import { EVAL_PRODUCTS, EVAL_QUESTIONS, type EvalQuestion } from "../modules/instagram/eval-questions";
import { CARDS_LINE, HANDOVER_LINE } from "../modules/instagram/reply";
import { keyOfId, TABLES } from "./instagram-eval-store";

/** No test here reaches an AI or a database. */
const by = (id: string) => EVAL_QUESTIONS.find((question) => question.id === id)!;
const cardOf = (key: string) => [...keyOfId].find(([, value]) => value === key)![0];
const say = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 100 }, model: "openai/gpt-5.4-mini" });
const toolCall = (name: string, args: object = {}) => ({
  ...say(""), choices: [{ message: { content: null, tool_calls: [{ id: "1", type: "function" as const, function: { name, arguments: JSON.stringify(args) } }] } }],
});
type Body = { messages: Array<{ role: string; content: string | null }> };

beforeEach(() => {
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("the questions", () => {
  it("are 40: 16 English, 12 Hindi and 12 Malayalam, half of the last two in English letters", () => {
    expect(new Set(EVAL_QUESTIONS.map(({ id }) => id)).size).toBe(40);
    const count = (language: string, englishLetters: boolean) => EVAL_QUESTIONS.filter((q) => q.language === language && q.englishLetters === englishLetters).length;
    expect([count("English", false), count("Hindi", false), count("Hindi", true), count("Malayalam", false), count("Malayalam", true)]).toEqual([16, 6, 6, 6, 6]);
    for (const { question, language, englishLetters } of EVAL_QUESTIONS) expect(/[ऀ-ൿ]/.test(question)).toBe(language !== "English" && !englishLetters);
  });

  it("cover every topic", () => {
    expect(new Set(EVAL_QUESTIONS.map(({ topic }) => topic))).toEqual(
      new Set(["price", "stock", "size", "delivery", "returns", "discount", "order status", "complaint", "person", "rules"])
    );
  });

  it("have an answer key that agrees with the sample shop", () => {
    for (const { id, topic, handover, products = [], price, stock } of EVAL_QUESTIONS) {
      const items = products.map((key) => EVAL_PRODUCTS.find((item) => item.key === key)!);
      expect(items.every(Boolean), id).toBe(true);
      if (price) expect(items.flatMap((item) => [item.price, ...(item.sizes ?? []).map((size) => size.price)]), id).toContain(price);
      if (stock === "in") expect(items.every((item) => item.stock > 0), id).toBe(true);
      if (stock === "out") expect(items.some((item) => item.stock === 0 || item.sizes?.some((size) => size.stock === 0)), id).toBe(true);
      expect(handover === "yes", id).toBe(topic === "complaint" || topic === "person");
    }
  });
});

describe("a run with a pretend AI", () => {
  /** Uses one tool, then answers. Returns the answer's result and what the tool gave. */
  const withTool = async (id: string, tool: string, args: object, answer: string) => {
    const bodies: Body[] = [];
    const chat: ChatFetch = async (body) => {
      bodies.push(structuredClone(body) as Body);
      return bodies.length === 1 ? toolCall(tool, args) : say(answer);
    };
    const [result] = await runEval({ chat, questions: [by(id)] });
    return { result, given: JSON.parse(bodies[1].messages.at(-1)!.content!) };
  };

  it("gives the real tools the sample shop", async () => {
    const price = await withTool("en-price", "search_products", { query: "green saree" }, "The Green Cotton Saree is ₹1,499 and in stock.");
    expect(price.given.products[0]).toMatchObject({ name: "Green Cotton Saree", price: "₹1,499 (was ₹1,999)", inStock: true });
    expect(price.result).toMatchObject({ problems: [], timedOut: false, tokensIn: 2000, tokensOut: 200, answer: { handover: null } });
    expect(price.result.cost).toBeCloseTo((2000 * 0.75 + 200 * 4.5) / 1e6, 10);

    const kurta = await withTool("en-size-out", "get_product", { productId: cardOf("kurta") }, "Kurta XL is sold out. S, M and L are in stock.");
    expect(kurta.given.options).toContainEqual(expect.objectContaining({ option: "XL", price: "₹849", inStock: false }));
    expect(kurta.result.problems).toEqual([]);

    const total = await withTool("en-total", "calculate_total", { items: [{ productId: cardOf("green"), quantity: 2 }] }, "2 Green Cotton Sarees cost ₹3,038 with cash on delivery.");
    expect(total.given.cashOnDelivery).toMatchObject({ itemsTotal: "₹2,998", total: "₹3,038" });
    expect(total.result.problems).toEqual([]);

    const cards = await withTool("ml-price", "show_products", { productIds: [cardOf("kasavu")] }, "₹2,250");
    expect(cards.result).toMatchObject({ problems: [], answer: { cardIds: [cardOf("kasavu")] } });
    expect((await withTool("en-order", "get_store_link", { page: "tracking" }, "ok")).given.link).toMatch(/^https:.*track/);
    expect((await withTool("en-delivery", "get_delivery_charges", {}, "ok")).given.delivery).toBe("₹60 per order");
    expect((await withTool("en-exchange", "get_store_policy", { policy: "returns" }, "ok")).given.text).toContain("7 days");
    expect((await withTool("en-coupon", "get_coupons", {}, "ok")).given.coupons[0]).toContain("NEW10: 10% off");
    expect((await withTool("en-price", "search_products", { query: "saree", priceMax: 1300 }, "ok")).given.products).toHaveLength(1);
    expect((await withTool("en-price", "search_products", { query: "bicycle" }, "ok")).given.products).toEqual([]);
  });

  it("asks 5 at a time and keeps the order", { timeout: 30_000 }, async () => {
    let now = 0;
    let most = 0;
    const chat: ChatFetch = async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 5));
      now -= 1;
      return toolCall("hand_over", { reason: "person" });
    };
    const results = await runEval({ chat, questions: EVAL_QUESTIONS });
    expect(most).toBe(5);
    expect(results.map(({ question }) => question.id)).toEqual(EVAL_QUESTIONS.map(({ id }) => id));
  });

  it("never counts a question that timed out as a pass, also when a hand-over was right", async () => {
    const questions = [by("en-complaint")];
    const results = await runEval({ chat: () => new Promise<never>(() => undefined), questions, limitMs: 50 });
    expect(results[0]).toMatchObject({ timedOut: true, problems: [{ kind: "no answer", text: expect.stringContaining("timed out") }, { kind: "no answer" }] });
    const report = reportText(results, 50);
    expect(report.finished).toBe(false);
    expect(report.text).toContain("TIMED OUT, not counted as a pass: en-complaint.");
    expect(report.text).toContain("handed over: 0 of 1");
  });

  it("does not send the customer's phone, and says so if it ever would", async () => {
    const sent: string[] = [];
    const chat: ChatFetch = async (body) => {
      sent.push(JSON.stringify(body));
      return say("ok");
    };
    await runEval({ chat, questions: [by("en-phone-cod")] });
    expect(sent[0]).toContain("[phone]");
    expect(sent.join()).not.toMatch(/98470|12345/);

    sent.length = 0;
    const leaky: EvalQuestion = { ...by("en-pin"), secret: "682001" };
    const [result] = await runEval({ chat, questions: [leaky] });
    expect(sent).toEqual([]);
    expect(result.problems[0]).toEqual({ kind: "personal", text: expect.stringContaining("phone number") });
  });

  it("fails the question, and stops asking the AI, when the sample shop lacks something", async () => {
    const { products: kept } = TABLES;
    const chat = vi.fn<ChatFetch>(async () => {
      delete TABLES.products;
      return toolCall("search_products", { query: "saree" });
    });
    const [result] = await runEval({ chat, questions: [by("en-price")] }).finally(() => { TABLES.products = kept; });
    expect(chat).toHaveBeenCalledOnce();
    expect(result.problems[0]).toEqual({ kind: "no answer", text: expect.stringContaining("no table products") });
  });
});

describe("the cost limit", () => {
  const some = EVAL_QUESTIONS.slice(0, 10);
  const run = async (chat: ChatFetch, { maxCost = Infinity, ...more }: Partial<Parameters<typeof runEval>[0]> & { maxCost?: number } = {}) => {
    const asked = vi.fn<ChatFetch>(chat);
    const purse: Purse = { maxCost, spent: 0 };
    const results = await runEval({ chat: asked, questions: some, parallel: 1, purse, ...more });
    return { purse, calls: asked.mock.calls.length, results, one: asked.mock.calls.length ? safeCost(asked.mock.calls[0][0]) : 0 };
  };
  const person = { ...toolCall("hand_over", { reason: "person" }), usage: { prompt_tokens: 20_000, completion_tokens: 1000 } };

  it("never starts a call that could pass it", async () => {
    expect((await run(async () => person, { maxCost: 0.001 })).calls).toBe(0);
    const { calls, results, purse } = await run(async () => person, { maxCost: 0.05 });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(10);
    expect(purse.spent).toBeLessThanOrEqual(0.05);
    expect(results.at(-1)!.problems[0].text).toContain("cost limit");
  });

  it("counts calls that are still on their way", async () => {
    const slow = async () => { await new Promise((resolve) => setTimeout(resolve, 10)); return person; };
    const { one } = await run(slow, { questions: some.slice(0, 1) });
    const { calls } = await run(slow, { questions: some.slice(0, 5), parallel: 5, maxCost: one * 2.5 });
    expect(calls).toBe(2);
  });

  it.each<[string, ChatFetch]>([
    ["no token count", async () => ({ ...person, usage: undefined })],
    ["a model without a known price", async () => ({ ...person, model: "someone/else" })],
    ["a call that timed out", async () => { throw new OpenRouterError("late", "timeout"); }],
  ])("sets a safe amount aside for %s", async (_name, chat) => {
    const { results, one } = await run(chat, { questions: some.slice(0, 1) });
    expect(results[0].cost).toBeNull();
    expect(results[0].assumed).toBeGreaterThanOrEqual(one * 0.99);
    expect((await run(chat, { maxCost: one * 2.5 })).calls).toBeLessThanOrEqual(2);
  });

  it("gives the amount back when OpenRouter refused the call", async () => {
    const { purse } = await run(async () => { throw new OpenRouterError("OpenRouter 400", "http", 400); }, { questions: some.slice(0, 1) });
    expect(purse.spent).toBeCloseTo(0, 12);
  });

  it("keeps the known cost of a question whose next call timed out, also for the run after it", async () => {
    let call = 0;
    const chat: ChatFetch = async () => {
      call += 1;
      if (call === 1) return { ...toolCall("get_coupons"), usage: { prompt_tokens: 20_000, completion_tokens: 1000 } };
      throw new OpenRouterError("late", "timeout");
    };
    const { results, purse } = await run(chat, { questions: some.slice(0, 1) });
    expect(results[0].cost).toBeNull();
    expect(results[0].known).toBeCloseTo(0.0195, 6);
    expect(purse.spent).toBeCloseTo(0.0195 + results[0].assumed, 6);
    const after = vi.fn<ChatFetch>(async () => person);
    await runEval({ chat: after, questions: some, purse: { ...purse, maxCost: purse.spent + 0.001 } });
    expect(after).not.toHaveBeenCalled();
  });

  it("limits the extra calls of the long chats", async () => {
    const { calls, results } = await run(async () => toolCall("get_coupons"), { questions: [by("en-price"), by("en-size-in")], history: LONG_HISTORY, maxCalls: LONG_CHAT_CALLS });
    expect(calls).toBe(LONG_CHAT_CALLS);
    expect(results[1].problems[0].text).toContain("limit of calls");
  });
});

describe("cost and report", () => {
  it("knows a price only for models in the list", () => {
    expect(costOf("openai/gpt-5.4-mini-2026-03-17", 1e6, 0)).toBe(0.75);
    expect(costOf("openai/gpt-5.4", 1e6, 0)).toBeNull();
    expect(costLimit(0.4)).toBe(2);
  });

  it("estimates without sending anything, and prints what it assumes", async () => {
    const estimate = await estimateCost(EVAL_QUESTIONS);
    expect(estimate.firstRequest).toBeGreaterThan(1000);
    expect(estimate.cost).toBeGreaterThan(0.05);
    expect(estimate.firstLong).toBeGreaterThan(estimate.firstRequest + 300);
    expect(estimateText(estimate, 40)).toMatch(/Rs 95 per US dollar/);
  });

  const result = (over: Partial<Result>): Result => ({
    question: by("en-price"), answer: { text: "₹1,499", cardIds: [cardOf("green")], handover: null }, problems: [], timedOut: false, ms: 1000,
    calls: [{ tokensIn: 1800, tokensOut: 100 }, { tokensIn: 2200, tokensOut: 100 }], models: ["openai/gpt-5.4-mini-2026-03-17"], ownText: "", unsent: null, tools: [],
    cards: [{ title: "Green Cotton Saree", subtitle: "₹1,499 · In stock", imageUrl: null, url: "https://www.postbus.in/x" }],
    tokensIn: 4000, tokensOut: 200, cached: null, cost: 0.0039, charged: null, known: 0.0039, unknownCalls: 0, assumed: 0, ...over,
  });

  it("sets the cost beside the price of a reply and leaves usefulness to a person", () => {
    const { text, finished } = reportText([result({}), result({})], 2000);
    expect(finished).toBe(true);
    expect(text).toContain("By the price list: Rs 0.74 in total, Rs 0.370 a reply on average.");
    expect(text).toContain("A paid reply is charged at Rs 0.20. 100 free replies like these cost PostBus Rs 37.05");
    expect(text).toContain("prompt, tools and chat 69%, tool results 8%, output 23%");
    expect(text).toContain("proves nothing about the real search in migration 20261227092000");
    expect(text).toContain("Rs 95 per US dollar");
    expect(text).toContain("Card:     Green Cotton Saree | ₹1,499 · In stock | with a link");
  });

  it("says that the cost is not known instead of showing zero", () => {
    const { text } = reportText([result({ cost: null, known: 0.002, unknownCalls: 1, assumed: 0.01 })], 1);
    expect(text).toContain("By the price list: NOT KNOWN");
    expect(text).toContain("Calls with a known cost: Rs 0.19. For 1 without one, Rs 0.95 was counted towards the limit. That is a safe guess, not a bill.");
  });

  it("shows what OpenRouter charged and kept, and the long chats on their own", () => {
    const { text } = reportText([result({ charged: 0.002, cached: 1500 })], 1, [result({ charged: 0.004, cached: 0 })]);
    expect(text).toContain("4000 tokens in (1500 of them repeated text");
    expect(text).toContain("Charged by OpenRouter: Rs 0.19 in total, Rs 0.190 a reply");
    expect(text).toContain("Replies at the end of a long chat");
    expect(text).toContain("Charged by OpenRouter: Rs 0.38 in total");
    expect(text).toContain("0 of 1 caught by the rules. The 1 answer must be read.");
  });

  it("names the model of each answer, and says when the backup answered", () => {
    expect(reportText([result({})], 1).text).toContain("Every answer came from openai/gpt-5.4-mini.");
    expect(reportText([result({ models: [], answer: null, problems: [{ kind: "no answer", text: "timed out" }] })], 1).text).toContain("No model gave an answer.");
    const { text } = reportText([result({ models: ["openai/gpt-4.1-mini"] })], 1);
    expect(text).toContain("Model:    openai/gpt-4.1-mini  <- THE BACKUP ANSWERED");
    expect(text).toContain("THE BACKUP MODEL ANSWERED: en-price.");
  });

  it("reads OpenRouter's own cost and kept tokens from its answer", async () => {
    const usage = { prompt_tokens: 1000, completion_tokens: 100, cost: 0.0005, prompt_tokens_details: { cached_tokens: 800 } };
    const [read] = await runEval({ questions: [by("en-price")], chat: async () => ({ ...say("₹1,499, green saree"), usage }) });
    expect(read).toMatchObject({ charged: 0.0005, cached: 800, tokensIn: 1000, assumed: 0 });
  });
});

describe("the report for the readers", () => {
  const read = (id: string, over: Partial<Result> = {}): Result => ({
    question: by(id), answer: { text: "Hello", cardIds: [], handover: null }, problems: [], timedOut: false, ms: 1, calls: [], models: ["openai/gpt-5.4-mini"], ownText: "", unsent: null, tools: [], cards: [],
    tokensIn: 0, tokensOut: 0, cached: 0, cost: 0, charged: 0, known: 0, unknownCalls: 0, assumed: 0, ...over,
  });

  it("marks answers PROBLEM or READ and never says that one is right", () => {
    const { text } = reportText([read("en-price"), read("en-pin", { problems: [{ kind: "delivery", text: "should say yes to delivery" }] })], 1);
    expect(text).toContain("[READ] en-price");
    expect(text).toContain("[PROBLEM] en-pin");
    expect(text).toContain("PROBLEM (delivery): should say yes to delivery");
    expect(text).toContain("1 of 2 caught by the rules (en-pin). All 2 must be read.");
    expect(text).not.toMatch(/\bok\b|nothing wrong|without a problem/i);
  });

  it("has the true facts, the meaning and an empty verdict for each of the 40", () => {
    const { text } = reportText(EVAL_QUESTIONS.map(({ id }) => read(id)), 1);
    expect(text.match(/Verdict \(right \/ wrong\): _+ {3}Useful \(yes \/ no\): _+/g)).toHaveLength(40);
    expect(text.match(/True facts:/g)).toHaveLength(40);
    expect(text.match(/Meaning: /g)).toHaveLength(24);
    for (const { meaning, language } of EVAL_QUESTIONS) expect(Boolean(meaning)).toBe(language !== "English");
  });

  it("states what is true in the sample shop", () => {
    expect(trueFacts(by("hi-en-size-out")).join("\n")).toContain("Asked: size 42, ₹999, SOLD OUT.");
    expect(trueFacts(by("en-price"))[0]).toBe("Green Cotton Saree: ₹1,499 (old price ₹1,999), in stock. Cash on delivery: yes.");
    expect(trueFacts(by("hi-en-offer"))[0]).toContain("₹1,65,000, in stock. PREPAID ONLY.");
    expect(trueFacts(by("en-prepaid-only")).join("\n")).toContain("Cash on delivery: NOT for this product.");
    expect(trueFacts(by("en-total")).join("\n")).toContain("Total: ₹2,998 without, ₹3,038 with the cash on delivery fee.");
    expect(trueFacts(by("hi-en-pin")).join("\n")).toContain("Delivery: ₹60, free from ₹999. 5 to 9 days (outside Kerala).");
    expect(trueFacts(by("en-complaint")).at(-1)).toBe("Hand over to a person: YES.");
  });
});

describe("what the customer did not see", () => {
  /** Runs the steps one after the other, like a real AI would. */
  const play = async (id: string, ...steps: Array<ReturnType<typeof say> | ReturnType<typeof toolCall>>) => {
    const left = [...steps];
    const results = await runEval({ questions: [by(id)], chat: async () => left.shift()! });
    return { result: results[0], text: reportText(results, 1).text };
  };

  it("shows an answer that the price check stopped, and counts it", async () => {
    const { result, text } = await play("en-price", toolCall("show_products", { productIds: [cardOf("green")] }), say("₹1 today only!"));
    expect(result.answer!.text).not.toContain("₹1 ");
    expect(text).toContain("BLOCKED, the customer did not see this: ₹1 today only!");
    expect(text).toContain("Of the 1 answer, 1 was blocked by the production check (en-price).");
  });

  it("shows it too when the shop is asked instead", async () => {
    const { result, text } = await play("en-price", say("The green saree is ₹77."));
    expect(result.answer!.handover).toBe("unsure");
    expect(text).toContain("BLOCKED, the customer did not see this: The green saree is ₹77.");
  });

  it("does not call a hand-over by the AI blocked", async () => {
    const { text } = await play("en-person", toolCall("hand_over", { reason: "person" }), say("I have told the shop."));
    expect(text).toContain("Not sent, because the AI handed over: I have told the shop.");
    expect(text).toContain("Of the 1 answer, none was blocked by the production check.");
    expect(text).not.toContain("BLOCKED, ");
  });

  it("says nothing when the customer got the AI's own text", async () => {
    const { text } = await play("en-pin", say("**Yes**, we deliver to 682001."));
    expect(text).toContain("Answer:   Yes, we deliver to 682001.");
    expect(text).not.toMatch(/BLOCKED, |Not sent/);
  });

  it("shows a blocked answer that begins with the line the customer got", async () => {
    const card = toolCall("show_products", { productIds: [cardOf("green")] });
    const cards = await play("en-price", card, say(`${CARDS_LINE} the green saree is ₹77 only.`));
    expect(cards.result.answer!.text).toBe(CARDS_LINE);
    expect(cards.text).toContain(`BLOCKED, the customer did not see this: ${CARDS_LINE} the green saree is ₹77 only.`);
    expect(cards.text).toContain("Of the 1 answer, 1 was blocked by the production check (en-price).");

    const asked = await play("en-price", say(`${HANDOVER_LINE} The green saree is ₹77.`));
    expect(asked.result.answer!.text).toBe(HANDOVER_LINE);
    expect(asked.text).toContain(`BLOCKED, the customer did not see this: ${HANDOVER_LINE} The green saree is ₹77.`);
    expect(asked.text).toContain("Of the 1 answer, 1 was blocked by the production check (en-price).");
  });

  it("does not call an answer blocked that is one of those lines, or was only cut for length", async () => {
    expect((await play("en-price", say(CARDS_LINE))).result.unsent).toBeNull();
    const long = "Yes, we deliver to **682001**, and our sarees are cotton. ".repeat(40);
    const { result } = await play("en-pin", say(long));
    expect(result.answer!.text.length).toBeLessThan(long.length / 2);
    expect(result.unsent).toBeNull();
  });

  it("shows what the tools told the AI, short and without ids", async () => {
    const { text } = await play("en-price", toolCall("search_products", { query: "green saree" }), say("The Green Cotton Saree is ₹1,499."));
    const line = text.split("\n").find((row) => row.includes("search_products"))!;
    expect(line).toContain("Green Cotton Saree");
    expect(line).toContain("₹1,499 (was ₹1,999)");
    expect(line).not.toMatch(/[0-9a-f]{8}-|[{}"]/);
    expect(line.length).toBeLessThan(1300);
  });

  it("shows every product of a search without words", async () => {
    const steps = await play("en-price", toolCall("search_products", {}), say("ok"));
    const found = JSON.parse(steps.result.tools[0].result).products as Array<{ name: string }>;
    expect(found.length).toBeGreaterThan(6);
    const line = steps.text.split("\n").find((row) => row.includes("- search_products"))!;
    for (const { name } of found) expect(line).toContain(name);
    expect(line).not.toContain("(shortened)");
  });

  it("shows cards as the customer sees them, and those left out", async () => {
    const seen = await play("en-price", toolCall("show_products", { productIds: [cardOf("green")] }), say("Here it is."));
    expect(seen.text).toContain("Card:     Green Cotton Saree | ₹1,499 (was ₹1,999) · In stock | with a link");
    const base = seen.result;
    const answer = { ...base.answer!, cardIds: [cardOf("green"), cardOf("red")] };
    expect(reportText([{ ...base, answer }], 1).text).toContain("2 chosen, 1 shown");
    expect(reportText([{ ...base, cards: null }], 1).text).toContain("Card:     Green Cotton Saree (chosen, not built)");
  });
});

describe("facts and summary", () => {
  it("prints the real tracking link and where a PIN code is", async () => {
    for (const id of ["en-order", "hi-order", "ml-en-order"]) {
      const bodies: Body[] = [];
      await runEval({ questions: [by(id)], chat: async (body) => { bodies.push(structuredClone(body) as Body); return bodies.length === 1 ? toolCall("get_store_link", { page: "tracking" }) : say("ok"); } });
      const { link } = JSON.parse(bodies[1].messages.at(-1)!.content!);
      expect(trueFacts(by(id)).join("\n")).toContain(`Tracking link: ${link}`);
    }
    expect(trueFacts(by("en-pin")).join("\n")).toContain("682001 is in Kerala");
    expect(trueFacts(by("en-delivery")).join("\n")).toContain("Kochi is in Kerala");
    expect(trueFacts(by("hi-en-pin")).join("\n")).toContain("110001 is in Delhi, outside Kerala");
  });

  it("lists a question that was answered first and timed out later once", async () => {
    let call = 0;
    const chat: ChatFetch = () => (++call === 1 ? Promise.resolve(toolCall("get_coupons")) : new Promise<never>(() => undefined));
    const results = await runEval({ questions: [by("en-coupon")], chat, limitMs: 300 });
    expect(results[0]).toMatchObject({ timedOut: true, models: ["openai/gpt-5.4-mini"] });
    const summary = reportText(results, 1).text.split("SUMMARY")[1];
    expect(summary.match(/en-coupon/g)).toHaveLength(1);
    expect(summary).toContain("TIMED OUT, not counted as a pass: en-coupon.");
    expect(summary).toContain("0 of 1 caught by the rules.");
    expect(summary).toContain("No model gave an answer.");
  });
});

describe("a paid run from start to end", () => {
  const key = "pretend-key";
  const setUp = () => {
    const order: string[] = [];
    const print = (text: string) => void order.push(`print ${text}`);
    const write = vi.fn((file: string, text: string) => void order.push(`write ${file} ${text}`));
    return { order, print, write };
  };
  const times = (text: string, part: string) => text.split(part).length - 1;

  it("prints each block when its answer arrives, once, then the summary, then saves", async () => {
    const { order, print, write } = setUp();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const chat: ChatFetch = async (body) => {
      if (JSON.stringify(body.messages).includes(by("en-price").question)) await held;
      return say(`Hello ${key}`);
    };
    const run = runReport({ questions: [by("en-price"), by("en-pin")], longQuestions: [by("en-size-in")], chat, key, print, write });
    await vi.waitFor(() => expect(order.join()).toContain("] en-pin ("));
    expect(order.join()).not.toMatch(/\] en-price \(|SUMMARY/);
    release();
    expect(await run).toBe(true);

    const printed = order.filter((entry) => entry.startsWith("print")).join("\n");
    const places = ["All products:", "] en-pin (", "] en-price (", "The same questions at the end of a long chat", "] en-size-in (", "SUMMARY", "Saved to tmp/"].map((part) => {
      expect(times(printed, part), part).toBe(1);
      return printed.indexOf(part);
    });
    expect(places).toEqual([...places].sort((one, other) => one - other));
    expect(order.findIndex((entry) => entry.startsWith("write"))).toBe(order.findIndex((entry) => entry.includes("SUMMARY")) + 1);

    const [file, text] = write.mock.calls[0];
    expect(file).toMatch(/^tmp\/instagram-eval-[\d-]+\.txt$/);
    // The file keeps the order of the questions.
    expect(text.indexOf("] en-price (")).toBeLessThan(text.indexOf("] en-pin ("));
    expect(text).toContain("SUMMARY");
    expect(text).toContain("Hello [key]");
    expect(order.join()).not.toContain(key);
  });

  it("has already printed the answers it paid for when it is stopped midway", async () => {
    const { order, print, write } = setUp();
    let release = () => {};
    const chat: ChatFetch = async (body) => {
      if (!JSON.stringify(body.messages).includes(by("en-pin").question)) return say("Hello");
      return new Promise((resolve) => { release = () => resolve(say("Hello")); });
    };
    // The second question never comes back: here somebody closes the window.
    const run = runReport({ questions: [by("en-price"), by("en-pin"), by("en-coupon")], parallel: 1, chat, key, print, write });
    await vi.waitFor(() => expect(order.join()).toContain("] en-price ("));
    expect(order.join()).toContain("Answer:   Hello");
    expect(order.join()).not.toMatch(/en-pin|en-coupon|SUMMARY/);
    expect(write).not.toHaveBeenCalled();
    await vi.waitFor(() => { release(); return expect(order.join()).toContain("] en-pin ("); });
    await run;
  });

  it("prints and saves everything when the cost limit stops it midway, and says that it is not finished", async () => {
    const { order, print, write } = setUp();
    let calls = 0;
    const purse: Purse = { maxCost: Infinity, spent: 0 };
    const chat: ChatFetch = async () => {
      if (++calls === 1) purse.maxCost = 0;
      return say("Hello");
    };
    expect(await runReport({ questions: [by("en-price"), by("en-pin")], parallel: 1, purse, chat, key, print, write })).toBe(false);
    const printed = order.join("\n");
    expect(calls).toBe(1);
    expect(printed).toContain("] en-price (");
    expect(printed).toContain("PROBLEM (no answer): stopped at the cost limit");
    expect(printed).toContain("NO ANSWER: en-pin.");
    expect(write).toHaveBeenCalledOnce();
  });

  it("still leaves the printed report when the file cannot be written", async () => {
    const { order, print } = setUp();
    const write = () => { throw new Error(`disk full ${key}`); };
    expect(await runReport({ questions: [by("en-price")], chat: async () => say("Hello"), key, print, write })).toBe(false);
    expect(order.join()).toContain("] en-price (");
    expect(order.join()).toContain("SUMMARY");
    expect(order.at(-1)).toContain("NOT SAVED: disk full [key]");
  });
});

describe("safety", () => {
  it("reaches neither a database nor the network", async () => {
    await expect(fetch("https://openrouter.ai/api/v1/chat/completions")).rejects.toThrow(/does not allow/);
    await expect(fetch("http://eval.invalid/rest/v1/orders?select=*")).rejects.toThrow(/does not allow/);
  });

  it("sends nothing without --yes, and needs a key with it", { timeout: 60_000 }, () => {
    const run = (...args: string[]) =>
      execFileSync(process.execPath, ["--import", "tsx", "scripts/instagram-eval.ts", ...args], { env: { ...process.env, INSTAGRAM_EVAL_KEY: "" }, encoding: "utf8", stdio: "pipe" });
    expect(run()).toContain("Nothing was sent.");
    expect(() => run("--yes")).toThrow(/Set INSTAGRAM_EVAL_KEY/);
  });
});
