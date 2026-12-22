"use client";

import { useSyncExternalStore } from "react";
import { Apple, Download, MonitorDown } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  detectPrintAgentPlatform,
  PRINT_AGENT_RELEASE,
  type PrintAgentPlatform,
} from "@/lib/print-agent/download";
import { cn } from "@/lib/utils";

type Props = {
  size?: "default" | "lg";
  className?: string;
};

const noopSubscribe = () => () => {};

/** Windows and Mac download buttons. The visitor's own OS is the primary button. */
export function PrintAgentDownloadButtons({ size = "default", className }: Props) {
  const platform = useSyncExternalStore<PrintAgentPlatform>(
    noopSubscribe,
    () => detectPrintAgentPlatform(navigator.userAgent),
    () => "other"
  );

  const { windows, mac } = PRINT_AGENT_RELEASE;
  const windowsPrimary = platform !== "mac" || !mac;

  return (
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:flex-wrap", className)}>
      <a
        href={windows.url}
        download={windows.fileName}
        className={cn(
          buttonVariants({ variant: windowsPrimary ? "primary" : "secondary", size }),
          "inline-flex items-center justify-center gap-2"
        )}
      >
        <MonitorDown className="size-4" aria-hidden />
        Download for Windows
        <Download className="size-3.5 opacity-70" aria-hidden />
      </a>
      {mac ? (
        <a
          href={mac.url}
          download={mac.fileName}
          className={cn(
            buttonVariants({ variant: windowsPrimary ? "secondary" : "primary", size }),
            "inline-flex items-center justify-center gap-2"
          )}
        >
          <Apple className="size-4" aria-hidden />
          Download for Mac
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
