import { afterEach, describe, expect, it, vi } from "vitest";
import { supabaseFetch } from "./fetch-timeout";

describe("supabaseFetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("passes an abort signal so hung auth calls can time out", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await supabaseFetch("https://example.test/auth");
    expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
