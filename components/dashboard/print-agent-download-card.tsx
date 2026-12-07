"use client";

import Link from "next/link";
import { Printer } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  PrintAgentDownloadButtons,
  usePrintAgentDownloads,
} from "@/components/print-agent/print-agent-download-buttons";
import { printAgentRequirementsLine } from "@/lib/print-agent/download";

/** Settings → Printing: install the desktop agent on the packing computer. */
export function PrintAgentDownloadCard() {
  const downloads = usePrintAgentDownloads();
  return (
    <Card className="xl:col-span-2">
      <CardHeader className="flex flex-row items-start gap-3 space-y-0">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
          <Printer className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <CardTitle>Install PostBus Print Agent</CardTitle>
          <CardDescription>
            Install it on the computer your label printer is connected to. Then pair it below with
            the code it shows, and labels print by themselves after booking.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <PrintAgentDownloadButtons />
        <p className="text-xs text-muted-foreground">
          {printAgentRequirementsLine(downloads)}. If Windows shows &ldquo;Windows protected your
          PC&rdquo;, choose <strong>More info → Run anyway</strong>.{" "}
          <Link href="/print-agent" className="font-medium text-brand hover:underline">
            Setup guide
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
