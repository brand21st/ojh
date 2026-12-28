import { cn } from "@/lib/utils";

/** Comparison or price table. The first cell of each row is its heading. */
export type ContentTableData = {
  title: string;
  intro: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
  note?: string;
  /** For short cells: fits a phone screen without sideways scrolling. */
  compact?: boolean;
};

/** Scrolls sideways on small screens, so the page itself never does. */
export function ContentTable({ table }: { table: Omit<ContentTableData, "intro"> }) {
  return (
    <>
      <div
        role="region"
        aria-label={table.title}
        tabIndex={0}
        className="mt-6 overflow-x-auto rounded-[22px] border border-border"
      >
        <table className={cn("w-full text-left text-sm", table.columns.length > 2 && !table.compact && "min-w-[560px]")}>
          <thead className="bg-surface text-ink">
            <tr>
              {table.columns.map((column) => (
                <th key={column} scope="col" className="px-5 py-3 font-semibold">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {table.rows.map(([heading, ...cells]) => (
              <tr key={heading}>
                <th scope="row" className="px-5 py-3 font-semibold text-ink">
                  {heading}
                </th>
                {cells.map((cell, index) => (
                  <td key={table.columns[index + 1]} className="px-5 py-3 text-zinc-700">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.note ? (
        <p className="mt-4 max-w-3xl text-sm leading-relaxed text-muted">{table.note}</p>
      ) : null}
    </>
  );
}
