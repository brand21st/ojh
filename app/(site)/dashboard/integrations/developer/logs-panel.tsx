"use client";

import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { Method, ModeBadge, StatusCode, copyText, type ApiMode } from "@/app/(site)/dashboard/integrations/developer/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";

type LogRow = {
  id: string;
  endpoint: string;
  method: string;
  response_status: number;
  duration_ms: number | null;
  request_id: string;
  created_at: string;
  mode: ApiMode;
  error_code: string | null;
  key_name: string | null;
};

const FILTERS = {
  mode: { label: "Mode", options: [["", "Test and live"], ["test", "Test"], ["live", "Live"]] },
  result: { label: "Result", options: [["", "All results"], ["success", "Successful"], ["error", "Errors"]] },
  method: { label: "Method", options: [["", "All methods"], ["GET", "GET"], ["POST", "POST"], ["PATCH", "PATCH"], ["DELETE", "DELETE"]] },
} as const;

export function LogsPanel() {
  const [filters, setFilters] = useState({ mode: "", result: "", method: "", request_id: "" });
  const logs = useInfiniteQuery({
    queryKey: ["merchant-api-logs", filters],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api<{ items: LogRow[]; next_cursor: string | null }>(
        `/api/v1/merchant-api/logs?${new URLSearchParams({ ...filters, cursor: pageParam })}`
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
  const rows = logs.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>API logs</CardTitle>
        <CardDescription>Every API call from this workspace. Customer details and request bodies are never stored here.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-4">
          {(Object.keys(FILTERS) as Array<keyof typeof FILTERS>).map((name) => (
            <select
              key={name}
              aria-label={FILTERS[name].label}
              value={filters[name]}
              onChange={(event) => setFilters((current) => ({ ...current, [name]: event.target.value }))}
              className="h-11 w-full rounded-[var(--radius-input)] border border-border bg-card px-3 text-sm"
            >
              {FILTERS[name].options.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          ))}
          <Input
            aria-label="Request ID"
            placeholder="Request ID"
            value={filters.request_id}
            onChange={(event) => setFilters((current) => ({ ...current, request_id: event.target.value.trim() }))}
          />
        </div>

        {logs.isLoading ? (
          <Skeleton className="h-64" />
        ) : logs.isError ? (
          <EmptyState icon={ScrollText} title="Could not load logs" description={logs.error.message} />
        ) : !rows.length ? (
          <EmptyState icon={ScrollText} title="No requests found" description="Calls show up here a moment after you make them." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem] text-left text-sm">
              <thead className="text-xs text-muted">
                <tr className="border-b border-border">
                  {["Status", "Request", "Mode", "Key", "Duration", "Time", "Request ID"].map((heading) => (
                    <th key={heading} scope="col" className="py-2 pr-4 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b border-border last:border-0">
                    <td className="py-2.5 pr-4">
                      <StatusCode status={row.response_status} />
                    </td>
                    <td className="py-2.5 pr-4">
                      <span className="flex items-center font-mono text-[13px]">
                        <Method method={row.method} />
                        {row.endpoint.replace(`${row.method} `, "")}
                      </span>
                      {row.error_code ? <span className="font-mono text-xs text-red-700">{row.error_code}</span> : null}
                    </td>
                    <td className="py-2.5 pr-4">
                      <ModeBadge mode={row.mode} />
                    </td>
                    <td className="py-2.5 pr-4">{row.key_name ?? "Console"}</td>
                    <td className="py-2.5 pr-4 tabular-nums">{row.duration_ms ?? "–"} ms</td>
                    <td className="whitespace-nowrap py-2.5 pr-4">{formatDate(row.created_at, true)}</td>
                    <td className="py-2.5">
                      <button
                        type="button"
                        className="font-mono text-xs text-muted underline-offset-2 hover:text-ink hover:underline"
                        aria-label={`Copy request ID ${row.request_id}`}
                        onClick={() => void copyText(row.request_id, "Request ID")}
                      >
                        {row.request_id.slice(0, 8)}…
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {logs.hasNextPage ? (
          <Button variant="secondary" disabled={logs.isFetchingNextPage} onClick={() => void logs.fetchNextPage()}>
            {logs.isFetchingNextPage ? "Loading…" : "Load more"}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
