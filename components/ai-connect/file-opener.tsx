"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/hooks/use-api";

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
      <Button onClick={again}>{progress.state === "failed" ? "Try again" : "Download again"}</Button>
    </div>
  );
}

/** A file from another workspace of the same member. Switching changes the whole dashboard, so it is their choice. */
export function SwitchWorkspace({ organizationId, name, onSwitched }: { organizationId: string; name: string; onSwitched?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const change = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await api("/api/v1/organizations/switch", { method: "POST", body: JSON.stringify({ organizationId }) });
      // A full reload drops everything the dashboard had loaded for the previous workspace.
      (onSwitched ?? (() => window.location.reload()))();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p>This file belongs to {name}. You are working in another workspace. Switching changes the whole dashboard to {name}.</p>
      {failed ? <p role="alert">Could not switch workspace. Try again in a minute.</p> : null}
      <Button onClick={change} disabled={busy}>Switch to {name}</Button>
    </div>
  );
}
