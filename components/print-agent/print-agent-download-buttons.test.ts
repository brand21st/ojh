import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { printAgentLatestQuery } from "@/components/print-agent/print-agent-download-buttons";
import { bundledPrintAgentDownloads, type PrintAgentDownloads } from "@/lib/print-agent/download";

const latest: PrintAgentDownloads = {
  version: "0.3.0",
  windows: { url: "https://example.test/win.exe", sizeLabel: "3.4 MB" },
  mac: { url: "https://example.test/mac.dmg", sizeLabel: "9.0 MB" },
};

function client() {
  // Same defaults as components/providers.tsx.
  return new QueryClient({
    defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false, retry: false } },
  });
}

async function observe(options: ReturnType<typeof printAgentLatestQuery>) {
  const observer = new QueryObserver(client(), options);
  const seen: (PrintAgentDownloads | undefined)[] = [];
  const unsubscribe = observer.subscribe((result) => seen.push(result.data));
  await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
  unsubscribe();
  return { first: observer.getCurrentResult().data, seen };
}

afterEach(() => vi.unstubAllGlobals());

describe("print agent download buttons", () => {
  it("settings_card_fetches_latest_release_instead_of_keeping_bundled_version", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(latest), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const options = printAgentLatestQuery();
    expect(options.placeholderData).toEqual(bundledPrintAgentDownloads());
    const { first } = await observe(options);
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/public/print-agent/latest");
    expect(first?.mac?.url).toBe("https://example.test/mac.dmg");
  });

  it("server_rendered_downloads_are_used_without_refetching", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(latest), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { first } = await observe(printAgentLatestQuery(bundledPrintAgentDownloads()));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(first?.version).toBe("0.2.4");
  });
});
