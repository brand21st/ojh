import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { insertOnce } from "@/lib/supabase/insert-once";

/** The real supabase-js client, with only the network replaced. */
function run(status: number, body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  );
  const client = createClient("http://localhost:9", "test-key", { global: { fetch } });
  return { fetch, result: insertOnce(client, "idempotency_keys", { organization_id: "o", key: "k" }, "organization_id,key") };
}

describe("insertOnce", () => {
  it("asks the database to skip a duplicate instead of failing", async () => {
    const { fetch, result } = run(201, [{ id: "new" }]);
    expect(await result).toEqual({ data: { id: "new" }, error: null });
    const [url, init] = fetch.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(new URL(String(url)).searchParams.get("on_conflict")).toBe("organization_id,key");
    expect(new Headers(init?.headers).get("prefer")).toContain("resolution=ignore-duplicates");
    expect(new Headers(init?.headers).get("prefer")).toContain("return=representation");
  });

  it("reports a skipped row as a duplicate, never as saved", async () => {
    const saved = await run(200, []).result;
    expect(saved.data).toBeNull();
    expect(saved.error?.code).toBe("23505");
  });

  it("passes on every other error", async () => {
    const { data, error } = await run(500, { code: "57014", message: "statement timeout" }).result;
    expect(data).toBeNull();
    expect(error).toMatchObject({ code: "57014", message: "statement timeout" });
  });
});
