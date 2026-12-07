/**
 * Fallback Print Agent installer bundled in `public/downloads`. The download buttons offer the
 * newest promoted GitHub release instead whenever one is at least this new
 * (see `modules/print-agent/releases.ts`).
 */
export const PRINT_AGENT_RELEASE = {
  version: "0.2.4",
  windows: {
    url: "/downloads/PostBus-Print-Agent-Setup-0.2.4.exe",
    fileName: "PostBus-Print-Agent-Setup-0.2.4.exe",
    sizeLabel: "3.4 MB",
  },
  mac: null as null | { url: string; fileName: string; sizeLabel: string },
} as const;

export const PRINT_AGENT_REQUIREMENTS = {
  windows: "Windows 10 or 11, 64-bit",
  mac: "macOS 11 or later (Apple Silicon and Intel)",
} as const;

export const PRINT_AGENT_LATEST_PATH = "/api/v1/public/print-agent/latest";

export function printAgentDownloadPath(platform: "windows" | "mac"): string {
  return `/api/v1/public/print-agent/download/${platform}`;
}

export type PrintAgentDownload = { url: string; sizeLabel: string };
export type PrintAgentDownloads = {
  version: string;
  windows: PrintAgentDownload | null;
  mac: PrintAgentDownload | null;
};

/** What the buttons offer when no promoted GitHub release is newer than the bundled installer. */
export function bundledPrintAgentDownloads(): PrintAgentDownloads {
  const { version, windows, mac } = PRINT_AGENT_RELEASE;
  return {
    version,
    windows: { url: windows.url, sizeLabel: windows.sizeLabel },
    mac: mac ? { url: mac.url, sizeLabel: mac.sizeLabel } : null,
  };
}

/** One line under the buttons, e.g. "Version 0.3.0 · Windows 10 or 11, 64-bit · macOS 11 or later (…)". */
export function printAgentRequirementsLine(downloads: PrintAgentDownloads): string {
  const parts = [`Version ${downloads.version}`];
  if (downloads.windows) parts.push(PRINT_AGENT_REQUIREMENTS.windows);
  if (downloads.mac) parts.push(PRINT_AGENT_REQUIREMENTS.mac);
  return parts.join(" · ");
}

export type PrintAgentPlatform = "windows" | "mac" | "other";

export function detectPrintAgentPlatform(userAgent: string | undefined | null): PrintAgentPlatform {
  const ua = (userAgent ?? "").toLowerCase();
  if (ua.includes("windows")) return "windows";
  if (ua.includes("mac os") || ua.includes("macintosh")) return "mac";
  return "other";
}
