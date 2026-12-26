"use client";

import { useQuery } from "@tanstack/react-query";
import { ITEMS_KEY, loadItems, ownerOf } from "@/components/ai-accountant/item-cost-store";
import { ItemCostTable } from "@/components/ai-accountant/item-cost-table";
import { HelpHint, Toolbar } from "@/components/ai-accountant/shared";
import { useAccountantStatus, useReadOnly } from "@/components/ai-accountant/shell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";

export default function ProductCostsPage() {
  const lapsed = useReadOnly();
  const me = useMe();
  const status = useAccountantStatus().data;
  const list = useQuery({ queryKey: ITEMS_KEY, queryFn: loadItems });
  const owner = ownerOf(me.data);
  const canEdit = meCan(me.data, "accounting.write");
  const error = (list.data ? null : list.error) ?? (owner ? null : me.error);
  return (
    <div className="space-y-4">
      <Toolbar
        title="Products & costs"
        hint={<HelpHint label="product costs">What you pay to buy or make one piece. PostBus takes it off each sale to work out your profit.</HelpHint>}
        sub={<p className="text-sm text-muted">Everything you shipped in the last 90 days, most ordered first. Type what one piece costs you.</p>}
      />
      {list.data && owner ? (
        <>
          {!canEdit && !lapsed ? <p className="text-sm text-ink">You can see costs but not change them. Ask the owner or an admin of this workspace for edit access.</p> : null}
          <ItemCostTable key={owner} owner={owner} items={list.data.items} registered={status?.gst.registered ?? false} needsRates={status?.gst.needsItemRates ?? false} booksFrom={status?.booksFrom} readOnly={lapsed || !canEdit} />
        </>
      ) : error ? (
        <div role="alert" className="space-y-3 rounded-xl border border-border p-6 text-center text-sm text-ink">
          <p>Your products could not be loaded. {error.message}</p>
          <Button
            size="sm"
            variant="secondary"
            disabled={list.isFetching}
            onClick={() => {
              if (!list.data) void list.refetch();
              if (!owner) void me.refetch();
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <Skeleton className="h-10 w-full max-w-sm" />
          <Skeleton className="h-96 w-full rounded-2xl" />
        </div>
      )}
    </div>
  );
}
