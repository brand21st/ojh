/** Current PostBus Print Agent installers served from `public/downloads`. Bump with each agent release. */
export const PRINT_AGENT_RELEASE = {
  version: "0.2.4",
  windows: {
    url: "/downloads/PostBus-Print-Agent-Setup-0.2.4.exe",
    fileName: "PostBus-Print-Agent-Setup-0.2.4.exe",
    sizeLabel: "3.4 MB",
    requirements: "Windows 10 or 11, 64-bit",
  },
  /** The Mac build is not published yet; buttons show "Coming soon" while this is null. */
  mac: null as null | { url: string; fileName: string; sizeLabel: string; requirements: string },
} as const;

export type PrintAgentPlatform = "windows" | "mac" | "other";

export function detectPrintAgentPlatform(userAgent: string | undefined | null): PrintAgentPlatform {
  const ua = (userAgent ?? "").toLowerCase();
  if (ua.includes("windows")) return "windows";
  if (ua.includes("mac os") || ua.includes("macintosh")) return "mac";
  return "other";
}
