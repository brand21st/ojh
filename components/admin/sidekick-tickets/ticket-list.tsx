"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { DataTable, type DataTableColumn } from "@/components/dashboard/data-table";
import { PageHeader } from "@/components/dashboard/page-header";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate } from "@/lib/format";
import { api, toSearchParams } from "@/lib/hooks/use-api";
import {
  shortAge,
  TICKET_STATUS_OPTIONS,
  TicketStatusBadge,
  type AdminTicketList,
  type AdminTicketRow,
} from "@/components/admin/sidekick-tickets/shared";

type TicketRow = AdminTicketRow & Record<string, unknown>;
type StatusTab = AdminTicketRow["status"] | "all";

export function SidekickTicketList() {
  const router = useRouter();
  const [status, setStatus] = useState<StatusTab>("open");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const ticketsQuery = useQuery({
    queryKey: ["admin", "sidekick-tickets", { status, q: debounced, page }],
    queryFn: () =>
      api<AdminTicketList>(
        `/api/admin/sidekick-tickets?${toSearchParams({
          status: status !== "all" ? status : undefined,
          q: debounced || undefined,
          page,
        })}`
      ),
  });

  const rows = (ticketsQuery.data?.tickets ?? []) as TicketRow[];

  const columns = useMemo<DataTableColumn<TicketRow>[]>(
    () => [
      {
        id: "number",
        header: "Ticket",
        hug: true,
        width: 120,
        cell: (row) => <span className="font-mono text-xs font-medium text-ink">{row.publicNumber}</span>,
      },
      {
        id: "organization",
        header: "Organization",
        cell: (row) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-ink">{row.organizationName || "—"}</p>
            {row.creatorName || row.creatorEmail ? (
              <p className="truncate text-xs text-muted">{row.creatorName || row.creatorEmail}</p>
            ) : null}
          </div>
        ),
      },
      {
        id: "summary",
        header: "Summary",
        fill: true,
        cell: (row) => (
          <p className="max-w-md truncate text-sm text-ink" title={row.summary}>
            {row.summary || "—"}
          </p>
        ),
      },
      {
        id: "status",
        header: "Status",
        cell: (row) => <TicketStatusBadge status={row.status} />,
      },
      {
        id: "age",
        header: "Age",
        cell: (row) => (
          <span className="whitespace-nowrap text-xs text-muted" title={formatDate(row.createdAt, true)}>
            {shortAge(row.createdAt)}
          </span>
        ),
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Support tickets"
        description="Merchant conversations Sidekick handed over to the PostBus team."
      />

      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <Tabs
          value={status}
          onValueChange={(value) => {
            setStatus(value as StatusTab);
            setPage(1);
          }}
        >
          <TabsList>
            {TICKET_STATUS_OPTIONS.map((option) => (
              <TabsTrigger key={option.value} value={option.value}>
                {option.label}
              </TabsTrigger>
            ))}
            <TabsTrigger value="all">All</TabsTrigger>
          </TabsList>
        </Tabs>
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by ticket number, org or summary"
          maxLength={100}
          className="md:max-w-xs"
        />
      </div>

      <DataTable
        columns={columns}
        data={rows}
        loading={ticketsQuery.isLoading}
        error={ticketsQuery.error instanceof Error ? ticketsQuery.error : null}
        emptyTitle="No tickets"
        emptyDescription="When Sidekick can't help a merchant, the ticket shows up here."
        page={page}
        pageSize={ticketsQuery.data?.pageSize ?? 20}
        total={ticketsQuery.data?.total ?? 0}
        onPageChange={setPage}
        onRowClick={(row) => router.push(`/admin/support-tickets/${row.id}`)}
        getRowId={(row) => row.id}
      />
    </div>
  );
}
