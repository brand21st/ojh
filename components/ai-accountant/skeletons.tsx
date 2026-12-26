import { Skeleton } from "@/components/ui/skeleton";

/** Three figures and a block, about the size of what comes in their place. */
export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="space-y-5">
      <Skeleton className="h-10 w-44" />
      <div className="grid gap-3 md:grid-cols-3">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-40 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-64 rounded-2xl" />
    </div>
  );
}

/** The whole AI Accountant before anything is known. */
export function FrameSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[76px] rounded-2xl" />
      <Skeleton className="h-12" />
      <PageSkeleton />
    </div>
  );
}

/** Rows of a table that is still loading, so an empty table is never taken for an answer. */
export function RowsSkeleton({ columns, rows = 5 }: { columns: number; rows?: number }) {
  return Array.from({ length: rows }, (_, row) => (
    <tr key={row} aria-hidden={row > 0 || undefined}>
      <td colSpan={columns} className="border-t border-border px-3 py-2">
        {row ? null : <span className="sr-only">Loading rows…</span>}
        <Skeleton className="h-5" style={{ width: `${92 - row * 9}%` }} />
      </td>
    </tr>
  ));
}
