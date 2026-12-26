import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { fetchAll, fetchAllIn } from "./fetch-all";

const SERVER_MAX_ROWS = 1000;

const rows = (count: number) => Array.from({ length: count }, (_, id) => ({ id }));
const ids = (count: number) => Array.from({ length: count }, (_, i) => `id-${i}`);

/** Like Supabase: `to` is inclusive and no response has more than 1,000 rows. */
function pageOver<T>(all: T[]) {
  return vi.fn(async (from: number, to: number) => ({
    data: all.slice(from, Math.min(to + 1, from + SERVER_MAX_ROWS)),
    error: null,
  }));
}

function pageWithRowsPerId(perId: number) {
  return vi.fn(async (chunk: string[], from: number, to: number) =>
    pageOver(chunk.flatMap((id) => Array.from({ length: perId }, (_, n) => `${id}:${n}`)))(from, to),
  );
}

describe("fetchAll", () => {
  it("returns every row, in order, past the 1,000-row limit", async () => {
    const page = pageOver(rows(2500));
    expect(await fetchAll(page)).toEqual(rows(2500));
    expect(page.mock.calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("handles a total that is exactly one page", async () => {
    expect(await fetchAll(pageOver(rows(1000)))).toHaveLength(1000);
  });

  it("returns an empty list when there are no rows", async () => {
    expect(await fetchAll(pageOver([]))).toEqual([]);
  });

  it("uses a custom page size", async () => {
    const page = pageOver(rows(5));
    expect(await fetchAll(page, 2)).toEqual(rows(5));
    expect(page).toHaveBeenCalledTimes(3);
  });

  it("throws when a read fails", async () => {
    await expect(fetchAll(async () => ({ data: null, error: { message: "boom" } }))).rejects.toThrow("boom");
  });

  it.each([0, -1, 1.5, 1001, Number.NaN])("refuses a page size of %s", async (pageSize) => {
    const page = pageOver(rows(5));
    await expect(fetchAll(page, pageSize)).rejects.toThrow("pageSize");
    expect(page).not.toHaveBeenCalled();
  });

  it("throws when a read gives neither rows nor an error", async () => {
    await expect(fetchAll(async () => ({ data: null, error: null }))).rejects.toThrow("no data");
  });

  it("throws rather than return part of the rows when a later page fails", async () => {
    const good = pageOver(rows(2500));
    await expect(
      fetchAll(async (from, to) => (from === 0 ? good(from, to) : { data: null, error: { message: "boom" } })),
    ).rejects.toThrow("boom");
  });

  it("works with a real supabase-js query", async () => {
    const offsets: (string | null)[] = [];
    const db = createClient("http://supabase.test", "key", {
      global: {
        fetch: async (input) => {
          const params = new URL(String(input)).searchParams;
          offsets.push(params.get("offset"));
          const from = Number(params.get("offset"));
          return Response.json(rows(1200).slice(from, from + Number(params.get("limit"))));
        },
      },
    });
    const all = await fetchAll((from, to) => db.from("orders").select("id").order("id").range(from, to));
    expect(all).toEqual(rows(1200));
    expect(offsets).toEqual(["0", "1000"]);
  });
});

describe("fetchAllIn", () => {
  it("does not query when there are no ids", async () => {
    const page = pageWithRowsPerId(3);
    expect(await fetchAllIn([], page)).toEqual([]);
    expect(page).not.toHaveBeenCalled();
  });

  it("returns the rows of every chunk of ids", async () => {
    const page = pageWithRowsPerId(3);
    const all = await fetchAllIn(ids(450), page);
    expect(all).toHaveLength(1350);
    expect(new Set(all).size).toBe(1350);
    expect(page.mock.calls.map(([chunk]) => chunk.length)).toEqual([100, 100, 100, 100, 50]);
  });

  it("reads every page of a chunk that has more than 1,000 rows", async () => {
    const page = pageWithRowsPerId(12);
    const all = await fetchAllIn(ids(150), page);
    expect(new Set(all).size).toBe(1800);
    expect(all).toHaveLength(1800);
    expect(page).toHaveBeenCalledTimes(3);
  });

  it("reads a repeated id once, even across chunks", async () => {
    expect(await fetchAllIn([...ids(250), ...ids(250)], pageWithRowsPerId(1))).toHaveLength(250);
  });

  it("throws when a read fails", async () => {
    await expect(
      fetchAllIn(["a"], async () => ({ data: null, error: { message: "boom" } })),
    ).rejects.toThrow("boom");
  });
});
