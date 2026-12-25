"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Workspace = { id: string; name: string };

const VISIBLE = [
  "Orders, parcels and tracking",
  "Failed bookings and delivery problems",
  "Order totals and India Post rates",
  "Customer name, city, state and PIN code",
];

export function ConsentForm({
  appName,
  appHost,
  email,
  workspaces,
  query,
}: {
  appName: string;
  appHost: string;
  email: string;
  workspaces: Workspace[];
  query: string;
}) {
  const [workspaceId, setWorkspaceId] = useState(workspaces.length === 1 ? workspaces[0].id : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // State updates too late to stop a second click in the same moment.
  const sending = useRef(false);

  async function answer(decision: "allow" | "cancel") {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      // Not a form post: the site's form-action rule would block the return to the app.
      const response = await fetch("/api/oauth/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, ...(decision === "allow" ? { organization_id: workspaceId } : {}), query }),
      });
      const reply = (await response.json().catch(() => null)) as { redirect_to?: string; error?: string } | null;
      if (response.ok && reply?.redirect_to) {
        // Stay busy until the app takes over.
        window.location.assign(reply.redirect_to);
        return;
      }
      setError(reply?.error ?? "PostBus could not finish connecting. Try again.");
    } catch {
      setError("Could not reach PostBus. Check your connection and try again.");
    }
    sending.current = false;
    setBusy(false);
  }

  const cancel = (
    <Button variant="secondary" disabled={busy} onClick={() => answer("cancel")}>
      Cancel
    </Button>
  );
  const alert = error ? (
    <p role="alert" className="mt-4 text-sm text-red-600">
      {error}
    </p>
  ) : null;

  if (!workspaces.length) {
    return (
      <>
        <p className="mt-1 text-sm text-muted">Signed in as {email}</p>
        <p className="mt-5 text-sm text-foreground">None of your workspaces can connect yet.</p>
        {alert}
        <div className="mt-6 flex justify-end">{cancel}</div>
      </>
    );
  }

  return (
    <>
      <p className="mt-1 text-sm text-muted">Signed in as {email}</p>
      <div className="mt-5">
        <p className="mb-1.5 text-sm font-medium text-foreground">Workspace</p>
        {workspaces.length === 1 ? (
          <p className="flex h-11 items-center rounded-[var(--radius-input)] border border-border px-3.5 text-sm text-foreground">
            {workspaces[0].name}
          </p>
        ) : (
          <Select value={workspaceId} onValueChange={setWorkspaceId} disabled={busy}>
            <SelectTrigger aria-label="Workspace">
              <SelectValue placeholder="Choose a workspace" />
            </SelectTrigger>
            <SelectContent>
              {workspaces.map((workspace) => (
                <SelectItem key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <p className="mt-5 text-sm font-medium text-foreground">{`${appName} will be able to see:`}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-foreground">
        {VISIBLE.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p className="mt-4 text-sm text-muted">
        It cannot book, change or cancel anything, and it never gets phone numbers, emails or street addresses.
      </p>
      <p className="mt-4 text-sm text-muted">
        {`Answers are sent to ${appName} (${appHost}). You can disconnect any time at `}
        <a href="/dashboard/integrations/ai" target="_blank" rel="noreferrer" className="text-brand underline-offset-2 hover:underline">
          postbus.in/dashboard/integrations/ai
        </a>
        .
      </p>
      {alert}
      <div className="mt-6 flex justify-end gap-3">
        {cancel}
        <Button disabled={busy || !workspaceId} onClick={() => answer("allow")}>
          Allow
        </Button>
      </div>
    </>
  );
}
