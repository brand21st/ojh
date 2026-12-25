/**
 * Scores the Instagram AI on the fixed questions in modules/instagram/eval-questions.ts. Paid AI calls.
 * No database is opened and .env files are not read.
 *
 *   npx tsx scripts/instagram-eval.ts                                      shows the expected cost, sends nothing
 *   INSTAGRAM_EVAL_KEY=<OpenRouter key> npx tsx scripts/instagram-eval.ts --yes     the paid run
 *   ... --yes en-price hi-price                                            only these questions
 */
import { costLimit, estimateCost, estimateText, reportText, runEval } from "./instagram-eval-kit";
import { allowPaidCalls } from "./instagram-eval-env";
import { openRouterFetch } from "../modules/agent-core/loop";
import { EVAL_QUESTIONS } from "../modules/instagram/eval-questions";

async function main() {
  const args = process.argv.slice(2);
  const ids = args.filter((arg) => arg !== "--yes");
  const unknown = ids.filter((id) => !EVAL_QUESTIONS.some((question) => question.id === id));
  if (unknown.length) throw new Error(`Unknown: ${unknown.join(", ")}`);
  const questions = ids.length ? EVAL_QUESTIONS.filter(({ id }) => ids.includes(id)) : EVAL_QUESTIONS;

  const estimate = await estimateCost(questions);
  console.log(estimateText(estimate, questions.length));
  if (!args.includes("--yes")) {
    console.log("\nNothing was sent. Add --yes to start the paid run.");
    return;
  }
  const apiKey = process.env.INSTAGRAM_EVAL_KEY?.trim();
  if (!apiKey) throw new Error("Set INSTAGRAM_EVAL_KEY to an OpenRouter key first.");

  allowPaidCalls();
  const openRouter = openRouterFetch("PostBus Instagram eval");
  const startedAt = Date.now();
  const results = await runEval({ questions, chat: (body, _key, options) => openRouter(body, apiKey, options), maxCost: costLimit(estimate.cost) });
  const { text, ok } = reportText(results, Date.now() - startedAt);
  console.log(`\n${text}`);
  if (!ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
