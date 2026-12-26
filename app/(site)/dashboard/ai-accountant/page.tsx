"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { AnswerCards } from "@/components/ai-accountant/overview/answer-cards";
import { GstQuestion } from "@/components/ai-accountant/overview/gst-question";
import { UpdateBar, useBooksUpdate, type UpdatePhase } from "@/components/ai-accountant/overview/books-update";
import { ProfitBreakdown } from "@/components/ai-accountant/overview/profit-breakdown";
import { TodoList } from "@/components/ai-accountant/overview/todo-list";
import { YearChart } from "@/components/ai-accountant/overview/year-chart";
import { Tile } from "@/components/ai-accountant/look";
import { overviewQuery } from "@/components/ai-accountant/queries";
import { LoadFailed, istToday, qs } from "@/components/ai-accountant/shared";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { Overview } from "@/modules/ai-accountant/overview";

const QUICK_QUESTIONS = ["What was my net profit last month?", "How much GST will I owe this month?", "Which COD payments need attention?"];

function monthName(date: string, year?: "numeric") {
  return new Date(`${date}T00:00:00Z`).toLocaleString("en-IN", { month: "long", year, timeZone: "UTC" });
}

/** In place of zeros while there are no figures yet. */
function FirstUpdate({ phase }: { phase: UpdatePhase }) {
  const coming = phase === "updating" || phase === "slow" || phase === "waiting";
  return (
    <Card className="space-y-1 p-6 text-center text-sm text-muted">
      {coming ? <h3 className="text-base font-semibold text-ink">Bringing in your orders</h3> : null}
      <p>{coming ? `Your first figures show here ${phase === "updating" ? "in a few minutes" : "once they are ready"}. You can leave this page.` : "Your profit, COD and GST show here after the first update."}</p>
    </Card>
  );
}

function AskCard() {
  return (
    <Card data-tone="violet" className="acct-tint h-full">
      <section aria-labelledby="ask-heading" className="space-y-3 p-4">
        <h2 id="ask-heading" className="flex items-center gap-2.5 text-sm font-semibold text-ink">
          <Tile icon={Sparkles} /> Ask your accountant
        </h2>
        <p className="text-xs text-muted">Answers come only from your books and say when costs are missing.</p>
        <div className="flex flex-col gap-2">
          {QUICK_QUESTIONS.map((q) => (
            <Link key={q} href={`/dashboard/ai-accountant/assistant${qs({ q })}`} className="acct-hover flex min-h-11 items-center rounded-xl border border-border bg-card px-3 py-2 text-sm text-ink">
              {q}
            </Link>
          ))}
        </div>
      </section>
    </Card>
  );
}

export default function AiAccountantOverviewPage() {
  const overview = useQuery(overviewQuery<Overview>());
  const { data, isError } = overview;
  const update = useBooksUpdate({ from: data?.lastSyncedAt, failed: isError });
  const unanswered = (update.status ?? data)?.gst.answered === false;
  const month = data?.period.from ?? istToday();

  function body() {
    // Figures from before the first update are empty, so they are not kept when newer ones fail to load.
    if (isError && !data?.lastSyncedAt) {
      return (
        <LoadFailed busy={overview.isFetching} onRetry={() => void overview.refetch()}>
          Your books could not be loaded. {overview.error.message}
        </LoadFailed>
      );
    }
    if (!data || (!data.lastSyncedAt && update.phase === "loading")) {
      return (
        <>
        <div className="grid gap-3 md:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-40 w-full rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-72 w-full rounded-2xl" />
        </>
      );
    }
    if (!data.lastSyncedAt) {
      return (
        <>
          {unanswered ? <GstQuestion hasFigures={false} canEdit={update.canEdit} /> : <FirstUpdate phase={update.phase} />}
          <TodoList overview={data} update={update} />
        </>
      );
    }
    return (
      <>
        {isError ? (
          <LoadFailed busy={overview.isFetching} onRetry={() => void overview.refetch()}>
            These figures could not be refreshed. You are seeing the last ones that loaded.
          </LoadFailed>
        ) : null}
        {unanswered ? <GstQuestion hasFigures canEdit={update.canEdit} /> : null}
        <AnswerCards overview={data} gstin={update.status?.gst.gstin} canEdit={update.canEdit} />
        <TodoList overview={data} update={update} />
        <ProfitBreakdown month={monthName(month)} pnl={data.pnl} codWaiting={data.cod.parcels > 0} />
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="min-w-0 lg:col-span-2">
            <YearChart />
          </div>
          <AskCard />
        </div>
      </>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold text-ink">{monthName(month, "numeric")}</h2>
        <UpdateBar update={update} />
      </div>
      {body()}
    </div>
  );
}
