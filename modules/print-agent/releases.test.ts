import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLatestPrintAgentRelease, resolvePrintAgentDownloads } from "@/modules/print-agent/releases";
import { resolvePrintAgentUpdate } from "@/modules/print-agent/updater";

const RELEASES_URL = "https://api.github.com/repos/brand21st/ojh/releases?per_page=30";
const LATEST_JSON_URL = "https://github.com/brand21st/ojh/releases/download/print-agent-v0.3.0/latest.json";

function release(tag: string, extra: Record<string, unknown> = {}) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: "2026-12-07T10:00:00Z",
    assets: [] as unknown[],
    ...extra,
  };
}

const v030 = release("print-agent-v0.3.0", {
  assets: [
    {
      name: "PostBus.Print.Agent_0.3.0_x64-setup.exe",
      size: 3_565_158,
      browser_download_url: "https://github.com/brand21st/ojh/releases/download/print-agent-v0.3.0/PostBus.Print.Agent_0.3.0_x64-setup.exe",
    },
    {
      name: "PostBus.Print.Agent_0.3.0_x64-setup.exe.sig",
      size: 420,
      browser_download_url: "https://github.com/brand21st/ojh/releases/download/print-agent-v0.3.0/PostBus.Print.Agent_0.3.0_x64-setup.exe.sig",
    },
    {
      name: "PostBus.Print.Agent_0.3.0_universal.dmg",
      size: 9_437_184,
      browser_download_url: "https://github.com/brand21st/ojh/releases/download/print-agent-v0.3.0/PostBus.Print.Agent_0.3.0_universal.dmg",
    },
    { name: "latest.json", size: 900, browser_download_url: LATEST_JSON_URL },
  ],
});

const latestJson = {
  version: "0.3.0",
  notes: "",
  pub_date: "2026-12-07T10:00:00Z",
  platforms: {
    "windows-x86_64": { url: "https://example.test/win.exe", signature: "sig-win" },
    "darwin-aarch64": { url: "https://example.test/mac.app.tar.gz", signature: "sig-mac" },
    "darwin-x86_64": { url: "https://example.test/mac.app.tar.gz", signature: "sig-mac" },
  },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function githubWith(releases: unknown[]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === RELEASES_URL) return json(releases);
    if (url === LATEST_JSON_URL) return json(latestJson);
    return json({ message: "Not Found" }, 404);
  });
}

const ENV_KEYS = [
  "PRINT_AGENT_UPDATE_VERSION",
  "PRINT_AGENT_UPDATE_URL",
  "PRINT_AGENT_UPDATE_SIGNATURE",
  "PRINT_AGENT_UPDATE_NOTES",
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.PRINT_AGENT_UPDATE_VERSION = "0.2.4";
  process.env.PRINT_AGENT_UPDATE_URL = "https://www.postbus.in/downloads/PostBus-Print-Agent-Setup-0.2.4.exe";
  process.env.PRINT_AGENT_UPDATE_SIGNATURE = "sig-env";
  delete process.env.PRINT_AGENT_UPDATE_NOTES;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.unstubAllGlobals();
});

describe("print agent releases", () => {
  it("picks_newest_non_prerelease_print_agent_tag", async () => {
    const fetchImpl = githubWith([
      release("print-agent-v0.4.0", { prerelease: true }),
      release("other-tag-v9.0.0"),
      v030,
      release("print-agent-v0.2.9"),
    ]);
    const latest = await getLatestPrintAgentRelease(fetchImpl as unknown as typeof fetch);
    expect(latest?.version).toBe("0.3.0");
  });

  it("ignores_drafts_and_prereleases_entirely", async () => {
    const fetchImpl = githubWith([
      release("print-agent-v0.4.0", { prerelease: true }),
      release("print-agent-v0.3.5", { draft: true }),
    ]);
    expect(await getLatestPrintAgentRelease(fetchImpl as unknown as typeof fetch)).toBeNull();
  });

  it("maps_assets_and_latest_json", async () => {
    const latest = await getLatestPrintAgentRelease(githubWith([v030]) as unknown as typeof fetch);
    expect(latest?.windows).toEqual({
      url: "https://github.com/brand21st/ojh/releases/download/print-agent-v0.3.0/PostBus.Print.Agent_0.3.0_x64-setup.exe",
      fileName: "PostBus.Print.Agent_0.3.0_x64-setup.exe",
      sizeBytes: 3_565_158,
    });
    expect(latest?.mac?.fileName).toBe("PostBus.Print.Agent_0.3.0_universal.dmg");
    expect(latest?.updaters["windows-x86_64"]).toEqual({ url: "https://example.test/win.exe", signature: "sig-win" });
    expect(latest?.updaters["darwin-aarch64"]?.signature).toBe("sig-mac");
    expect(latest?.publishedAt).toBe("2026-12-07T10:00:00Z");
  });

  it("falls_back_to_env_manifest_when_github_fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ message: "rate limited" }, 403)));
    const forbidden = await resolvePrintAgentUpdate("windows", "x86_64", "0.2.3");
    expect(forbidden?.version).toBe("0.2.4");
    expect(forbidden?.signature).toBe("sig-env");

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network down"))));
    const offline = await resolvePrintAgentUpdate("windows", "x86_64", "0.2.3");
    expect(offline?.version).toBe("0.2.4");
  });

  it("windows_update_comes_from_release_latest_json", async () => {
    vi.stubGlobal("fetch", githubWith([v030]));
    const update = await resolvePrintAgentUpdate("windows", "x86_64", "0.2.4");
    expect(update).toMatchObject({ version: "0.3.0", url: "https://example.test/win.exe", signature: "sig-win" });
  });

  it("env_manifest_wins_when_it_is_newer_than_the_release", async () => {
    process.env.PRINT_AGENT_UPDATE_VERSION = "0.3.1";
    vi.stubGlobal("fetch", githubWith([v030]));
    const update = await resolvePrintAgentUpdate("windows", "x86_64", "0.2.4");
    expect(update).toMatchObject({ version: "0.3.1", signature: "sig-env" });
  });

  it("darwin_update_for_both_arches", async () => {
    vi.stubGlobal("fetch", githubWith([v030]));
    expect((await resolvePrintAgentUpdate("darwin", "aarch64", "0.2.9"))?.signature).toBe("sig-mac");
    expect((await resolvePrintAgentUpdate("darwin", "x86_64", "0.2.9"))?.version).toBe("0.3.0");
    expect(await resolvePrintAgentUpdate("darwin", "aarch64", "0.3.0")).toBeNull();
  });

  it("env_manifest_is_never_offered_to_macs", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json([], 200)));
    expect(await resolvePrintAgentUpdate("darwin", "aarch64", "0.1.0")).toBeNull();
    expect(await resolvePrintAgentUpdate("linux", "x86_64", "0.1.0")).toBeNull();
  });

  it("downloads_use_release_when_newer_and_constants_otherwise", async () => {
    const latest = await getLatestPrintAgentRelease(githubWith([v030]) as unknown as typeof fetch);
    const fromRelease = resolvePrintAgentDownloads(latest);
    expect(fromRelease.version).toBe("0.3.0");
    expect(fromRelease.windows?.url).toContain("PostBus.Print.Agent_0.3.0_x64-setup.exe");
    expect(fromRelease.windows?.sizeLabel).toBe("3.4 MB");
    expect(fromRelease.mac?.sizeLabel).toBe("9.0 MB");

    const fallback = resolvePrintAgentDownloads(null);
    expect(fallback.version).toBe("0.2.4");
    expect(fallback.windows?.url).toBe("/downloads/PostBus-Print-Agent-Setup-0.2.4.exe");
    expect(fallback.mac).toBeNull();
  });
});
