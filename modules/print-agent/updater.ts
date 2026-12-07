import { getLatestPrintAgentRelease, type PrintAgentUpdaterPlatform } from "@/modules/print-agent/releases";

export type PrintAgentUpdateManifest = {
  version: string;
  url: string;
  signature: string;
  notes?: string;
  pubDate?: string;
};

function parseVersion(input: string): number[] {
  const cleaned = input.trim().replace(/^v/i, "");
  return cleaned.split(".").map((part) => {
    const match = /^(\d+)/.exec(part);
    return match ? Number.parseInt(match[1], 10) : 0;
  });
}

export function isVersionNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}

export function readPrintAgentUpdateManifest(): PrintAgentUpdateManifest | null {
  const version = process.env.PRINT_AGENT_UPDATE_VERSION?.trim();
  const url = process.env.PRINT_AGENT_UPDATE_URL?.trim();
  const signature = process.env.PRINT_AGENT_UPDATE_SIGNATURE?.trim();
  if (!version || !url || !signature) return null;
  if (!url.startsWith("https://")) return null;

  const notes = process.env.PRINT_AGENT_UPDATE_NOTES?.trim();
  const pubDate = process.env.PRINT_AGENT_UPDATE_PUB_DATE?.trim();

  return {
    version,
    url,
    signature,
    notes: notes || undefined,
    pubDate: pubDate || undefined,
  };
}

function updaterPlatform(target: string, arch: string): PrintAgentUpdaterPlatform | null {
  if (target === "windows" && arch === "x86_64") return "windows-x86_64";
  if (target === "darwin" && arch === "aarch64") return "darwin-aarch64";
  if (target === "darwin" && arch === "x86_64") return "darwin-x86_64";
  return null;
}

/**
 * The update for an installed agent: the newest promoted GitHub release's `latest.json` entry,
 * or the Windows env manifest (`PRINT_AGENT_UPDATE_*`), whichever is newer.
 */
export async function resolvePrintAgentUpdate(
  target: string,
  arch: string,
  currentVersion: string
): Promise<PrintAgentUpdateManifest | null> {
  const platform = updaterPlatform(target, arch);
  if (!platform) return null;

  const fromEnv = platform === "windows-x86_64" ? readPrintAgentUpdateManifest() : null;
  const release = await getLatestPrintAgentRelease();
  const entry = release?.updaters[platform];
  const fromRelease: PrintAgentUpdateManifest | null =
    release && entry
      ? { version: release.version, url: entry.url, signature: entry.signature, pubDate: release.publishedAt || undefined }
      : null;

  const best =
    fromEnv && fromRelease
      ? isVersionNewer(fromEnv.version, fromRelease.version)
        ? fromEnv
        : fromRelease
      : (fromRelease ?? fromEnv);
  if (!best || !isVersionNewer(best.version, currentVersion)) return null;
  return best;
}
