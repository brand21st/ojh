import {
  bundledPrintAgentDownloads,
  PRINT_AGENT_RELEASE,
  type PrintAgentDownloads,
} from "@/lib/print-agent/download";
import { isVersionNewer } from "@/modules/print-agent/updater";

/**
 * Print Agent releases are published by GitHub Actions to the public `brand21st/ojh` repo as
 * `print-agent-v<version>` pre-releases. A release reaches merchants (downloads and
 * auto-update) only after it is promoted: "Set as a pre-release" unticked on GitHub.
 */
const RELEASES_URL = "https://api.github.com/repos/brand21st/ojh/releases?per_page=30";
const TAG_PREFIX = "print-agent-v";
const REVALIDATE_SECONDS = 600;
const TIMEOUT_MS = 5_000;

export type PrintAgentAsset = { url: string; fileName: string; sizeBytes: number };
export type PrintAgentUpdaterPlatform = "windows-x86_64" | "darwin-aarch64" | "darwin-x86_64";
export type PrintAgentUpdaterEntry = { url: string; signature: string };

export type PrintAgentRelease = {
  version: string;
  publishedAt: string;
  windows: PrintAgentAsset | null;
  mac: PrintAgentAsset | null;
  /** Only the platforms the release's `latest.json` actually lists. */
  updaters: Partial<Record<PrintAgentUpdaterPlatform, PrintAgentUpdaterEntry>>;
};

export type { PrintAgentDownloads };

type GithubAsset = { name?: unknown; size?: unknown; browser_download_url?: unknown };
type GithubRelease = {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  published_at?: unknown;
  assets?: unknown;
};

/** tauri-action may also write bundle-suffixed keys (e.g. `windows-x86_64-nsis`). */
const UPDATER_KEYS: Record<PrintAgentUpdaterPlatform, string[]> = {
  "windows-x86_64": ["windows-x86_64", "windows-x86_64-nsis"],
  "darwin-aarch64": ["darwin-aarch64", "darwin-aarch64-app", "darwin-universal", "darwin-universal-app"],
  "darwin-x86_64": ["darwin-x86_64", "darwin-x86_64-app", "darwin-universal", "darwin-universal-app"],
};

async function fetchJson(fetchImpl: typeof fetch, url: string, github: boolean): Promise<unknown> {
  const headers: Record<string, string> = { "User-Agent": "postbus-print-agent-releases" };
  if (github) {
    headers.Accept = "application/vnd.github+json";
    const token = process.env.GITHUB_TOKEN?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const response = await fetchImpl(url, {
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    next: { revalidate: REVALIDATE_SECONDS },
  } as RequestInit);
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`);
  return response.json();
}

function toAsset(asset: GithubAsset | undefined): PrintAgentAsset | null {
  if (!asset || typeof asset.browser_download_url !== "string" || typeof asset.name !== "string") return null;
  if (!asset.browser_download_url.startsWith("https://")) return null;
  return {
    url: asset.browser_download_url,
    fileName: asset.name,
    sizeBytes: typeof asset.size === "number" ? asset.size : 0,
  };
}

function readUpdaters(latest: unknown): PrintAgentRelease["updaters"] {
  const platforms = (latest as { platforms?: Record<string, unknown> } | null)?.platforms;
  const updaters: PrintAgentRelease["updaters"] = {};
  if (!platforms || typeof platforms !== "object") return updaters;
  for (const [platform, keys] of Object.entries(UPDATER_KEYS) as [PrintAgentUpdaterPlatform, string[]][]) {
    for (const key of keys) {
      const entry = platforms[key] as { url?: unknown; signature?: unknown } | undefined;
      if (
        entry &&
        typeof entry.url === "string" &&
        entry.url.startsWith("https://") &&
        typeof entry.signature === "string" &&
        entry.signature.trim()
      ) {
        updaters[platform] = { url: entry.url, signature: entry.signature };
        break;
      }
    }
  }
  return updaters;
}

/** Newest promoted (non-draft, non-pre-release) Print Agent release, or null. Never throws. */
export async function getLatestPrintAgentRelease(
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<PrintAgentRelease | null> {
  try {
    const list = await fetchJson(fetchImpl, RELEASES_URL, true);
    if (!Array.isArray(list)) return null;
    const promoted = (list as GithubRelease[])
      .filter(
        (item) =>
          typeof item.tag_name === "string" &&
          item.tag_name.startsWith(TAG_PREFIX) &&
          item.draft !== true &&
          item.prerelease !== true
      )
      .map((item) => ({ item, version: (item.tag_name as string).slice(TAG_PREFIX.length) }));
    if (promoted.length === 0) return null;
    const newest = promoted.reduce((best, next) => (isVersionNewer(next.version, best.version) ? next : best));

    const assets = (Array.isArray(newest.item.assets) ? newest.item.assets : []) as GithubAsset[];
    const named = (test: (name: string) => boolean) =>
      assets.find((asset) => typeof asset.name === "string" && test(asset.name.toLowerCase()));
    const latestJson = toAsset(named((name) => name === "latest.json"));
    let updaters: PrintAgentRelease["updaters"] = {};
    if (latestJson) {
      try {
        updaters = readUpdaters(await fetchJson(fetchImpl, latestJson.url, false));
      } catch {
        updaters = {};
      }
    }

    return {
      version: newest.version,
      publishedAt: typeof newest.item.published_at === "string" ? newest.item.published_at : "",
      windows: toAsset(named((name) => name.endsWith(".exe"))),
      mac: toAsset(named((name) => name.endsWith(".dmg"))),
      updaters,
    };
  } catch {
    return null;
  }
}

function sizeLabel(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * What the download buttons offer: the promoted GitHub release when it is at least as new as
 * the installer bundled in `public/downloads`, otherwise the bundled Windows installer.
 */
export function resolvePrintAgentDownloads(release: PrintAgentRelease | null): PrintAgentDownloads {
  const bundled = PRINT_AGENT_RELEASE;
  if (release && (release.windows || release.mac) && !isVersionNewer(bundled.version, release.version)) {
    return {
      version: release.version,
      windows: release.windows
        ? { url: release.windows.url, sizeLabel: sizeLabel(release.windows.sizeBytes) }
        : { url: bundled.windows.url, sizeLabel: bundled.windows.sizeLabel },
      mac: release.mac ? { url: release.mac.url, sizeLabel: sizeLabel(release.mac.sizeBytes) } : null,
    };
  }
  return bundledPrintAgentDownloads();
}
