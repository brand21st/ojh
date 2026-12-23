/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Test-only: gives a hand-written Supabase fake the upsert that insertOnce makes, using the fake's
 * own insert. Like PostgREST, a skipped duplicate is an empty list with no error.
 * Any other upsert keeps the fake's usual chaining.
 */
export function insertOnceUpsert(builder: any) {
  return (row: unknown, options?: { ignoreDuplicates?: boolean }) => {
    if (!options?.ignoreDuplicates) return builder;
    return {
      select: async (columns: string) => {
        const pending = builder.insert(row);
        const result = await (typeof pending?.select === "function" ? pending.select(columns) : pending);
        if (result?.error?.code === "23505") return { data: [], error: null };
        if (result?.error) return { data: null, error: result.error };
        const saved = Array.isArray(result?.data) ? result.data[0] : result?.data;
        return { data: [saved?.id ? saved : { id: "inserted-row" }], error: null };
      },
    };
  };
}
