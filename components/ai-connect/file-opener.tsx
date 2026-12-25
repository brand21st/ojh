"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";

type Progress = { state: "loading" } | { state: "saved"; name: string } | { state: "failed"; reason: string };

const COULD_NOT_OPEN = "Could not open the file. Try again in a minute.";

async function download(url: string, label: string) {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) {
    const answer = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(answer?.message || COULD_NOT_OPEN);
  }
  const name = response.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/i)?.[1] ?? label;
  const address = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
  return name;
}

/** Saves one file as soon as the page opens, and says why when PostBus refuses it. */
export function FileOpener({ label, url }: { label: string; url: string }) {
  const [progress, setProgress] = useState<Progress>({ state: "loading" });
  const started = useRef(false);

  const open = useCallback(async () => {
    try {
      setProgress({ state: "saved", name: await download(url, label) });
    } catch (error) {
      // A dropped connection carries browser text, not a PostBus reason.
      setProgress({ state: "failed", reason: error instanceof Error && !(error instanceof TypeError) ? error.message : COULD_NOT_OPEN });
    }
  }, [label, url]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void open();
  }, [open]);

  const again = () => {
    setProgress({ state: "loading" });
    void open();
  };

  if (progress.state === "loading") return <p role="status">Getting the file...</p>;
  return (
    <div className="space-y-4">
      <p role={progress.state === "failed" ? "alert" : "status"}>
        {progress.state === "failed" ? progress.reason : `Downloaded ${progress.name}.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={again}>{progress.state === "failed" ? "Try again" : "Download again"}</Button>
        {/* Phone browsers inside chat apps can ignore the download above. */}
        {progress.state === "saved" ? <a href={url} className={buttonVariants({ variant: "secondary" })}>Open the file</a> : null}
      </div>
    </div>
  );
}
