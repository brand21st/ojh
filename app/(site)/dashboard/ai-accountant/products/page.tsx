"use client";

import { useQuery } from "@tanstack/react-query";
import { ITEMS_KEY, ITEMS_URL, ItemCostTable } from "@/components/ai-accountant/item-cost-table";
import { HelpHint, Toolbar } from "@/components/ai-accountant/shared";
import { useReadOnly } from "@/components/ai-accountant/shell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import type { SoldItem } from "@/modules/ai-accountant/items";

export default function ProductCostsPage() {
  const readOnly = useReadOnly();
  const list = useQuery({ queryKey: ITEMS_KEY, queryFn: () => api<{ items: SoldItem[] }>(ITEMS_URL) });
  return (
    <div className="space-y-4">
      <Toolbar
        title="Products & costs"
        hint={<HelpHint label="product costs">What you pay to buy or make one piece. PostBus takes it off each sale to work out your profit.</HelpHint>}
        sub={<p className="text-sm text-muted">Everything you shipped in the last 90 days, most ordered first. Type what one piece costs you.</p>}
      />
      {list.data ? (
        <ItemCostTable items={list.data.items} readOnly={readOnly} />
      ) : list.isError ? (
        <div role="alert" className="space-y-3 rounded-xl border border-border p-6 text-center text-sm text-ink">
          <p>Your products could not be loaded. {list.error.message}</p>
          <Button size="sm" variant="secondary" disabled={list.isFetching} onClick={() => list.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <Skeleton className="h-72 w-full rounded-2xl" />
      )}
    </div>
  );
}
