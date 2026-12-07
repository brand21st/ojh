"use client";

import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Apple, Download, MonitorDown } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  bundledPrintAgentDownloads,
  detectPrintAgentPlatform,
  PRINT_AGENT_LATEST_PATH,
  printAgentDownloadPath,
  type PrintAgentDownloads,
  type PrintAgentPlatform,
} from "@/lib/print-agent/download";
import { cn } from "@/lib/utils";

const noopSubscribe = () => () => {};

export function printAgentLatestQuery(initial?: PrintAgentDownloads) {
  return {
    queryKey: ["print-agent-latest"],
    queryFn: async (): Promise<PrintAgentDownloads> => {
      const response = await fetch(PRINT_AGENT_LATEST_PATH);
      if (!response.ok) throw new Error(`Print Agent latest returned ${response.status}`);
      return (await response.json()) as PrintAgentDownloads;
    },
    // Server-rendered data is fresh; without it (Settings), show the bundled installer only as a
    // placeholder so the latest promoted release is still fetched.
    initialData: initial,
    placeholderData: initial ? undefined : bundledPrintAgentDownloads(),
    staleTime: 10 * 60_000,
  };
}

/** Current downloads from postbus.in; starts from the server-rendered or bundled values. */
export function usePrintAgentDownloads(initial?: PrintAgentDownloads): PrintAgentDownloads {
  const { data } = useQuery(printAgentLatestQuery(initial));
  return data ?? bundledPrintAgentDownloads();
}

type Props = {
  size?: "default" | "lg";
  className?: string;
  /** Server-rendered downloads (landing page); the Settings card relies on the fetch. */
  initial?: PrintAgentDownloads;
};

/** Windows and Mac download buttons. The visitor's own OS is the primary button. */
export function PrintAgentDownloadButtons({ size = "default", className, initial }: Props) {
  const platform = useSyncExternalStore<PrintAgentPlatform>(
    noopSubscribe,
    () => detectPrintAgentPlatform(navigator.userAgent),
    () => "other"
  );
  const { windows, mac } = usePrintAgentDownloads(initial);
  const macPrimary = platform === "mac" && !!mac;

  return (
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:flex-wrap", className)}>
      {windows ? (
        <a
          href={printAgentDownloadPath("windows")}
          className={cn(
            buttonVariants({ variant: macPrimary ? "secondary" : "primary", size }),
            "inline-flex items-center justify-center gap-2"
          )}
        >
          <MonitorDown className="size-4" aria-hidden />
          Download for Windows
          <Download className="size-3.5 opacity-70" aria-hidden />
        </a>
      ) : null}
      {mac ? (
        <a
          href={printAgentDownloadPath("mac")}
          className={cn(
            buttonVariants({ variant: macPrimary ? "primary" : "secondary", size }),
            "inline-flex items-center justify-center gap-2"
          )}
        >
          <Apple className="size-4" aria-hidden />
          Download for Mac
          <Download className="size-3.5 opacity-70" aria-hidden />
        </a>
      ) : (
        <span
          aria-disabled="true"
          title="The Mac version is on its way"
          className={cn(
            buttonVariants({ variant: "secondary", size }),
            "inline-flex cursor-not-allowed items-center justify-center gap-2 opacity-60"
          )}
        >
          <Apple className="size-4" aria-hidden />
          Mac — coming soon
        </span>
      )}
    </div>
  );
}
