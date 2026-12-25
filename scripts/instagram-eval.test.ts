import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { costLimit, costOf, estimateCost, estimateText, LONG_CHAT_CALLS, LONG_HISTORY, reportText, runEval, safeCost, spentBy, type Result } from "./instagram-eval-kit";
import { OpenRouterError, type ChatFetch } from "../modules/agent-core/loop";
import { EVAL_PRODUCTS, EVAL_QUESTIONS, type EvalQuestion } from "../modules/instagram/eval-questions";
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

  it("asks 5 at a time and keeps the order", async () => {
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
    expect(report.ok).toBe(false);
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
  const run = async (chat: ChatFetch, more: Partial<Parameters<typeof runEval>[0]> = {}) => {
    const asked = vi.fn<ChatFetch>(chat);
    const results = await runEval({ chat: asked, questions: some, parallel: 1, ...more });
    return { calls: asked.mock.calls.length, results, one: asked.mock.calls.length ? safeCost(asked.mock.calls[0][0]) : 0 };
  };
  const person = { ...toolCall("hand_over", { reason: "person" }), usage: { prompt_tokens: 20_000, completion_tokens: 1000 } };

  it("never starts a call that could pass it", async () => {
    expect((await run(async () => person, { maxCost: 0.001 })).calls).toBe(0);
    const { calls, results } = await run(async () => person, { maxCost: 0.05 });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(10);
    expect(spentBy(results)).toBeLessThanOrEqual(0.05);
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
    const { results } = await run(async () => { throw new OpenRouterError("OpenRouter 400", "http", 400); }, { questions: some.slice(0, 1) });
    expect(spentBy(results)).toBe(0);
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
    calls: [{ tokensIn: 1800, tokensOut: 100 }, { tokensIn: 2200, tokensOut: 100 }], models: ["openai/gpt-5.4-mini-2026-03-17"],
    tokensIn: 4000, tokensOut: 200, cached: null, cost: 0.0039, charged: null, assumed: 0, ...over,
  });

  it("sets the cost beside the price of a reply and leaves usefulness to a person", () => {
    const { text, ok } = reportText([result({}), result({})], 2000);
    expect(ok).toBe(true);
    expect(text).toContain("Useful: NOT SCORED");
    expect(text).toContain("By the price list: Rs 0.74 in total, Rs 0.370 a reply on average.");
    expect(text).toContain("A paid reply is charged at Rs 0.20. 100 free replies like these cost PostBus Rs 37.05");
    expect(text).toContain("prompt, tools and chat 69%, tool results 8%, output 23%");
    expect(text).toContain("Read all the answers");
    expect(text).toContain("proves nothing about the real search in migration 20261227092000");
    expect(text).toContain("Rs 95 per US dollar");
    expect(text).toContain("Cards:    Green Cotton Saree");
  });

  it("says that the cost is not known instead of showing zero", () => {
    const { text } = reportText([result({ cost: null, assumed: 0.01 })], 1);
    expect(text).toContain("By the price list: NOT KNOWN");
    expect(text).toContain("Up to Rs 0.95 more");
  });

  it("shows what OpenRouter charged and kept, and the long chats on their own", () => {
    const { text } = reportText([result({ charged: 0.002, cached: 1500 })], 1, [result({ charged: 0.004, cached: 0 })]);
    expect(text).toContain("4000 tokens in (1500 of them repeated text");
    expect(text).toContain("Charged by OpenRouter: Rs 0.19 in total, Rs 0.190 a reply");
    expect(text).toContain("Replies at the end of a long chat");
    expect(text).toContain("Charged by OpenRouter: Rs 0.38 in total");
    expect(text).toContain("Automatic checks: 1 of 1");
  });

  it("names the model of each answer, and says when the backup answered", () => {
    expect(reportText([result({})], 1).text).toContain("Every answer came from openai/gpt-5.4-mini.");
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
