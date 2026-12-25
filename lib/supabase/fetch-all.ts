type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Reads every row, one page at a time. Callers must order by a unique column (`id`) last, or pages can overlap. */
export async function fetchAll<T>(
  page: (from: number, to: number) => Page<T>,
  pageSize = 1000,
): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await page(from, from + pageSize - 1);
    if (error) throw new Error(error.message, { cause: error });
    const rows = data ?? [];
    for (const row of rows) all.push(row);
    if (rows.length < pageSize) return all;
  }
}

/** Reads every row for a list of ids, a chunk of ids at a time. Callers must order by a unique column (`id`) last, or pages can overlap. */
export async function fetchAllIn<T>(
  ids: string[],
  page: (ids: string[], from: number, to: number) => Page<T>,
  chunk = 200,
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const all: T[] = [];
  for (let start = 0; start < unique.length; start += chunk) {
    const chunkIds = unique.slice(start, start + chunk);
    const rows = await fetchAll<T>((from, to) => page(chunkIds, from, to));
    for (const row of rows) all.push(row);
  }
  return all;
}
