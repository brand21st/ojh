/**
 * Asks the Instagram AI the fixed questions in modules/instagram/eval-questions.ts and writes a report for people
 * to read and judge, in tmp/ (not in git). Paid AI calls.
 * No database is opened and .env files are not read.
 *
 *   npx tsx scripts/instagram-eval.ts                                      shows the expected cost, sends nothing
 *   INSTAGRAM_EVAL_KEY=<OpenRouter key> npx tsx scripts/instagram-eval.ts --yes     the paid run
 *   ... --yes en-price hi-price                                            only these questions
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { costLimit, estimateCost, estimateText, LONG_CHAT_CALLS, LONG_CHAT_IDS, LONG_HISTORY, reportText, runEval, type Purse } from "./instagram-eval-kit";
import { allowPaidCalls } from "./instagram-eval-env";
import { openRouterFetch, type ChatFetch } from "../modules/agent-core/loop";
import { EVAL_QUESTIONS } from "../modules/instagram/eval-questions";

async function main() {
  const args = process.argv.slice(2);
  const ids = args.filter((arg) => arg !== "--yes");
  const unknown = ids.filter((id) => !EVAL_QUESTIONS.some((question) => question.id === id));
  if (unknown.length) throw new Error(`Unknown: ${unknown.join(", ")}`);
  const questions = ids.length ? EVAL_QUESTIONS.filter(({ id }) => ids.includes(id)) : EVAL_QUESTIONS;

  // A run of chosen questions is for a quick look, so it skips the long chats.
  const longChats = !ids.length;
  const estimate = await estimateCost(questions, longChats);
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
  const chat: ChatFetch = (body, _key, options) => openRouter(body, apiKey, options);
  // One purse for both runs.
  const purse: Purse = { maxCost: costLimit(estimate.cost), spent: 0 };
  const results = await runEval({ questions, chat, purse });
  const ms = Date.now() - startedAt;
  const long = longChats
    ? await runEval({ questions: EVAL_QUESTIONS.filter(({ id }) => LONG_CHAT_IDS.includes(id)), chat, history: LONG_HISTORY, parallel: 1, maxCalls: LONG_CHAT_CALLS, purse })
    : [];
  const report = reportText(results, ms, long);
  const text = report.text.replaceAll(apiKey, "[key]");
  mkdirSync("tmp", { recursive: true });
  const file = `tmp/instagram-eval-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.txt`;
  writeFileSync(file, `${text}\n`);
  console.log(`\n${text}\n\nSaved to ${file}. Read every answer in it and fill in the verdicts.`);
  if (!report.finished) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
