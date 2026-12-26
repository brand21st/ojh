"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { rowKey } from "./row-identity";

/** Rows a merchant adds, orders and removes, up to a limit. The keyboard follows the row that was added or moved. */
export function RowList<Row extends object | string>({ id, title, noun, hint, rows, max, blank, onRows, highlighted, onRowFocus, children }: {
  id: string;
  title: string;
  /** What one row is, in lower case. */
  noun: string;
  hint?: string;
  rows: Row[];
  max: number;
  blank: () => Row;
  /** Gives a change to apply to the current rows. */
  onRows: (edit: (rows: Row[]) => Row[]) => void;
  /** Key of a row to point out. */
  highlighted?: string | null;
  onRowFocus?: (row: Row) => void;
  /** The fields of one row. They say which row it is. */
  children: (row: Row, index: number) => ReactNode;
}) {
  const focusNext = useRef<(() => HTMLElement | null | undefined) | null>(null);
  useEffect(() => {
    focusNext.current?.()?.focus();
    focusNext.current = null;
  }, [rows]);
  const firstField = (index: number) => [...(document.getElementById(`${id}-row${index}`)?.querySelectorAll<HTMLInputElement>("button, input:not([type=file]), textarea") ?? [])].find((field) => !field.disabled);

  function add() {
    focusNext.current = () => firstField(rows.length);
    const row = blank();
    onRows((current) => (current.length < max ? [...current, row] : current));
  }
  function remove(index: number) {
    focusNext.current = () => (rows.length > 1 ? firstField(Math.min(index, rows.length - 2)) : document.getElementById(`${id}-add`));
    onRows((current) => current.filter((_, i) => i !== index));
  }
  function move(index: number, to: number) {
    // At either end only the other arrow works.
    const direction = to < index ? (to > 0 ? "up" : "down") : to < rows.length - 1 ? "down" : "up";
    focusNext.current = () => document.getElementById(`${id}-${direction}${to}`);
    onRows((current) => {
      const next = [...current];
      const [moved] = next.splice(index, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  return (
    <section aria-labelledby={`${id}-rows`} className="grid gap-2">
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <h4 id={`${id}-rows`} className="text-xs font-semibold">{title}</h4>
          <span className="text-[11px] tabular-nums text-muted">{rows.length}/{max}</span>
        </div>
        {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
      </div>
      {rows.map((row, index) => {
        const n = index + 1;
        const key = typeof row === "string" ? String(index) : rowKey(row);
        return (
          <div key={key} className={cn("rounded-lg border border-border p-2", key === highlighted && "border-ink")} onFocus={onRowFocus && (() => onRowFocus(row))}>
            <div className="flex items-center justify-end">
              <Button type="button" id={`${id}-up${index}`} size="icon-xs" variant="ghost" aria-label={`Move ${noun} ${n} up`} disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp /></Button>
              <Button type="button" id={`${id}-down${index}`} size="icon-xs" variant="ghost" aria-label={`Move ${noun} ${n} down`} disabled={index === rows.length - 1} onClick={() => move(index, index + 1)}><ArrowDown /></Button>
              <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove ${noun} ${n}`} onClick={() => remove(index)}><Trash2 /></Button>
            </div>
            <div id={`${id}-row${index}`} className="grid gap-2">{children(row, index)}</div>
          </div>
        );
      })}
      {rows.length < max ? (
        <Button type="button" id={`${id}-add`} size="xs" variant="secondary" className="justify-self-start" onClick={add}><Plus />Add {noun}</Button>
      ) : <p className="text-xs text-muted">That is the most {noun}s one section can hold.</p>}
    </section>
  );
}
