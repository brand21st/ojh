/**
 * Compares Sidekick models on the fixed questions in sidekick-eval-cases.ts. Paid AI calls.
 * No database is opened and .env files are not read.
 *
 *   SIDEKICK_EVAL_KEY=<OpenRouter key> npx tsx scripts/sidekick-eval.mts [model ...]
 */
import { openRouterFetch, runAgentLoop } from "../modules/agent-core/loop";
import { resilientChat } from "../modules/agent-core/resilient-chat";
import { ACTION_TOOLS } from "../modules/sidekick/actions/propose";
import type { SidekickCtx } from "../modules/sidekick/context";
import { helpForPrompt } from "../modules/sidekick/help";
import { pageContextMessage, sidekickSystemPrompt } from "../modules/sidekick/prompt";
import { ORDER_TOOLS } from "../modules/sidekick/tools/orders";
import { READ_TOOLS } from "../modules/sidekick/tools/read";
import { EVAL_CASES, evalTools, scoreCase, type EvalCase } from "./sidekick-eval-cases";

/** US$ per million tokens in and out, from OpenRouter on 2026-12-25. */
const PRICES: Record<string, [number, number]> = {
  "openai/gpt-4o-mini": [0.15, 0.6],
  "openai/gpt-4.1-mini": [0.4, 1.6],
  "openai/gpt-5.4-mini": [0.75, 4.5],
};
const PARALLEL = 6;
const PAGE = { path: "/dashboard" };

const apiKey = process.env.SIDEKICK_EVAL_KEY?.trim();
if (!apiKey) {
  console.error("Set SIDEKICK_EVAL_KEY to an OpenRouter key first.");
  process.exit(1);
}
const models = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(PRICES);
const help = await helpForPrompt();
const chat = openRouterFetch("PostBus Sidekick eval");

async function runCase(model: string, test: EvalCase) {
  const tenant = {
    userId: "eval", email: null, fullName: null, organizationId: "eval", organizationName: "Test Shop",
    role: "MANAGER", permissions: test.permissions ?? ["orders.read", "orders.write", "shipments.read", "shipments.write"],
  } as SidekickCtx["tenant"];
  const startedAt = Date.now();
  try {
    const out = await runAgentLoop({
      messages: [
        { role: "system", content: sidekickSystemPrompt({ today: "2026-12-25", tenant, help }) },
        { role: "user", content: pageContextMessage(PAGE) },
        { role: "user", content: test.question },
      ],
      tools: evalTools({ ...READ_TOOLS, ...ORDER_TOOLS, ...ACTION_TOOLS }, test),
      ctx: { tenant, page: PAGE, threadId: "eval" } as SidekickCtx,
      model,
      apiKey: apiKey!,
      chat: resilientChat({ chat, models: [model], deadlineAt: startedAt + 75_000 }),
      deadlineAt: startedAt + 75_000,
      retryEmpty: true,
    });
    return { test, ms: Date.now() - startedAt, problems: scoreCase(test, out), answer: out.answer, tokensIn: out.tokensIn, tokensOut: out.tokensOut };
  } catch (error) {
    return { test, ms: Date.now() - startedAt, problems: [`no answer: ${error instanceof Error ? error.message : "unknown"}`], answer: "", tokensIn: 0, tokensOut: 0 };
  }
}

for (const model of models) {
  const queue = [...EVAL_CASES];
  const results: Awaited<ReturnType<typeof runCase>>[] = [];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let test = queue.shift(); test; test = queue.shift()) results.push(await runCase(model, test));
    })
  );
  const failed = results.filter((result) => result.problems.length);
  const times = results.map((result) => result.ms).sort((a, b) => a - b);
  const [priceIn, priceOut] = PRICES[model] ?? [NaN, NaN];
  const cost = results.reduce((sum, result) => sum + (result.tokensIn * priceIn + result.tokensOut * priceOut) / 1e6, 0);
  console.log(`\n${model}: ${results.length - failed.length}/${results.length} passed · median ${(times[Math.floor(times.length / 2)] / 1000).toFixed(1)} s · slowest ${(times.at(-1)! / 1000).toFixed(1)} s · US$${cost.toFixed(3)}`);
  for (const { test, problems, answer } of failed) {
    console.log(`  ${test.group}/${test.id}: ${problems.join("; ")}\n    ${answer.replace(/\s+/g, " ").slice(0, 400)}`);
  }
}
