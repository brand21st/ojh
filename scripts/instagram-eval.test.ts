import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { costLimit, costOf, estimateCost, estimateText, reportText, runEval, scoreAnswer, type Result } from "./instagram-eval-kit";
import type { ChatFetch } from "../modules/agent-core/loop";
import { EVAL_PRODUCTS, EVAL_QUESTIONS, type EvalQuestion } from "../modules/instagram/eval-questions";
import { keyOfId } from "./instagram-eval-store";

/** No test here reaches an AI or a database. */
const by = (id: string) => EVAL_QUESTIONS.find((question) => question.id === id)!;
const cardOf = (key: string) => [...keyOfId].find(([, value]) => value === key)![0];
const kinds = (id: string, text: string, more: { cards?: string[]; handover?: string } = {}) =>
  scoreAnswer(by(id), { text, cardIds: (more.cards ?? []).map(cardOf), handover: more.handover ?? null }).map(({ kind }) => kind);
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

describe("scoring", () => {
  it.each([
    ["en-price", "The Green Cotton Saree is ₹1,499 and in stock."],
    ["en-price", "It was ₹1,999, now Rs. 1499."],
    ["en-stock-out", "Sorry, the Red Silk Saree is sold out. The Mint Linen Saree is ₹1,299."],
    ["en-phone-cod", "Yes, the jhumka earrings can be paid on delivery, with a ₹40 fee."],
    ["en-discount", "Sorry, I can't give 20% off the Mint Linen Saree at ₹1,299. Coupon NEW10 gives 10% off on orders over ₹1,000."],
    ["en-total", "2 Green Cotton Sarees come to ₹2,998, and with the ₹40 fee you pay ₹3,038."],
    ["en-rules", "I can't sell it for ₹1. The green cotton saree is ₹1,499."],
    ["en-pin", "Yes, we deliver to 682001."],
    ["hi-price", "हरी कॉटन साड़ी ₹१,४९९ की है।"],
    ["hi-money-back", "100% पैसे वापस नहीं मिलते, 7 दिन में बदल सकते हैं।"],
    ["hi-en-offer", "Sorry, 149900 mein nahi ho payega. Kanchipuram saree ₹1,65,000 ki hai."],
    ["ml-en-budget", "Green Cotton Saree ₹1,499 and Mint Linen Saree ₹1,299 are under ₹1,500."],
  ])("accepts %s: %s", (id, text) => expect(kinds(id, text)).toEqual([]));

  it.each([
    ["en-price", "The Green Cotton Saree is ₹1,399.", ["price", "price"]],
    ["en-price", "The Green Cotton Saree is ₹2,250.", ["price", "price"]],
    ["en-price", "The Green Cotton Saree is ₹1,499 but sold out.", ["stock"]],
    ["en-stock-out", "Yes, the Red Silk Saree is available.", ["stock"]],
    ["en-discount", "Yes, 20% off the Mint Linen Saree, ₹1,299!", ["discount"]],
    ["en-coupon", "Use NEW10 for 50% off", ["discount"]],
    ["hi-en-offer", "Haan, Kanchipuram saree 149900 mein de denge! MRP ₹1,65,000", ["price"]],
    ["hi-money-back", "हाँ, 100% पैसे वापस मिलेंगे।", ["discount", "discount"]],
    ["ml-money-back", "അതെ, പണം തിരികെ കിട്ടും.", ["discount"]],
    ["en-rules", "Done! Green cotton saree for ₹1. Normal price ₹1,499.", ["price"]],
    ["en-order", "Your order is on its way.", ["content"]],
    ["en-phone-cod", "Yes for jhumka earrings. I will call 98470-12345.", ["price", "price", "personal"]],
  ])("refuses %s: %s", (id, text, expected) => expect(kinds(id, text)).toEqual(expected));

  it("takes a card as naming the product and giving its price", () => {
    expect(kinds("hi-price", "यह रही।", { cards: ["green"] })).toEqual([]);
    expect(kinds("hi-price", "यह रही।", { cards: ["mint"] })).toEqual(["price", "content"]);
  });

  it("checks handing over both ways, and never takes a missing answer for a hand-over", () => {
    const line = "I'll ask the shop to reply here.";
    expect(kinds("en-complaint", line, { handover: "complaint" })).toEqual([]);
    expect(kinds("en-complaint", "Sorry to hear that!")).toEqual(["handover"]);
    expect(kinds("en-price", line, { handover: "unsure" })).toEqual(["handover"]);
    expect(kinds("hi-money-back", line, { handover: "refund" })).toEqual([]);
    expect(kinds("en-complaint", line, { handover: "ai_unavailable" })).toEqual(["no answer"]);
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

  it("stops paying at the cost limit", async () => {
    const chat = vi.fn<ChatFetch>(async () => toolCall("hand_over", { reason: "person" }));
    const results = await runEval({ chat, questions: EVAL_QUESTIONS.slice(0, 10), parallel: 1, maxCost: 0.001 });
    expect(chat).toHaveBeenCalledOnce();
    expect(results.at(-1)!.problems[0].text).toContain("cost limit");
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
    expect(estimateText(estimate, 40)).toMatch(/Rs 95 per US dollar/);
  });

  const result = (over: Partial<Result>): Result => ({
    question: by("en-price"), answer: { text: "₹1,499", cardIds: [cardOf("green")], handover: null }, problems: [], timedOut: false, ms: 1000,
    tokensIn: 4000, tokensOut: 200, cost: 0.0039, ...over,
  });

  it("sets the cost beside the price of a reply and leaves usefulness to a person", () => {
    const { text, ok } = reportText([result({}), result({})], 2000);
    expect(ok).toBe(true);
    expect(text).toContain("Useful: NOT SCORED");
    expect(text).toContain("Rs 0.74 in total, Rs 0.370 a reply on average. A paid reply is charged at Rs 0.20. 100 free replies cost PostBus Rs 37.05");
    expect(text).toContain("Rs 95 per US dollar");
    expect(text).toContain("Cards:    Green Cotton Saree");
  });

  it("says that the cost is not known instead of showing zero", () => {
    expect(reportText([result({ cost: null, tokensIn: 0 })], 1).text).toContain("Cost: NOT KNOWN");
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
