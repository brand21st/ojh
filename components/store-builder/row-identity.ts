/**
 * Rows of a list have no id of their own, or one that can't be trusted. This follows the objects instead: an edited row
 * keeps the key of the one it replaces, so React keeps its fields and an upload that finishes late finds its own row.
 */
const keys = new WeakMap<object, string>();
let last = 0;

export function rowKey(row: object): string {
  const key = keys.get(row) ?? `r${++last}`;
  keys.set(row, key);
  return key;
}

/** Makes `next` the same row as `row`. */
export function continueRow<T extends object>(row: object, next: T): T {
  const key = keys.get(row);
  if (key) keys.set(next, key);
  return next;
}

/** The rows with a change to one of them. Unchanged when that row is gone. */
export function editRow<Row extends object>(rows: Row[], key: string, patch: Partial<Row>): Row[] {
  return rows.some((row) => rowKey(row) === key) ? rows.map((row) => (rowKey(row) === key ? continueRow(row, { ...row, ...patch }) : row)) : rows;
}
