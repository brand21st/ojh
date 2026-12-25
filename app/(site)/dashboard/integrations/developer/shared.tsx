"use client";

import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ApiMode = "live" | "test";

export const API_BASE = "https://www.postbus.in/api/merchant/v1";

export type ApiKeyRow = {
  id: string;
  name: string;
  key_prefix: string;
  status: string;
  scopes?: string[];
  last_used_at?: string | null;
  created_at?: string;
  expires_at?: string | null;
  revoked_at?: string | null;
};

export type Access = { live: boolean; sandbox: boolean; webhooks: boolean };

export function keyMode(prefix: string): ApiMode {
  return prefix.startsWith("pb_test_") ? "test" : "live";
}

export async function copyText(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${label} copied.`);
  } catch {
    toast.error("Could not copy. Select the text and copy it yourself.");
  }
}

export function ModeBadge({ mode }: { mode: ApiMode }) {
  return <Badge variant={mode === "test" ? "warning" : "success"}>{mode === "test" ? "Test" : "Live"}</Badge>;
}

export function StatusCode({ status }: { status: number }) {
  return (
    <Badge variant={status < 400 ? "success" : status < 500 ? "warning" : "error"} className="tabular-nums">
      {status}
    </Badge>
  );
}

const METHOD_COLOR: Record<string, string> = {
  GET: "text-emerald-700",
  POST: "text-blue-700",
  PATCH: "text-amber-700",
  DELETE: "text-red-700",
};

export function Method({ method }: { method: string }) {
  return (
    <span className={cn("inline-block w-14 shrink-0 font-mono text-xs font-semibold", METHOD_COLOR[method])}>
      {method}
    </span>
  );
}

export function ModeSwitch({
  value,
  onChange,
  label,
}: {
  value: ApiMode;
  onChange: (mode: ApiMode) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-border bg-surface-soft p-0.5">
      {(["test", "live"] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
          className={cn(
            "min-h-9 rounded-md px-4 text-sm font-medium transition-colors",
            value === mode ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink"
          )}
        >
          {mode === "test" ? "Test" : "Live"}
        </button>
      ))}
    </div>
  );
}

export function SecretReveal({ secret, label, onDone }: { secret: string; label: string; onDone: () => void }) {
  return (
    <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950">
      <p className="text-sm font-medium">Copy your {label} now. It will not be shown again.</p>
      <code className="mt-2 block break-all rounded-md bg-white px-3 py-2 text-sm">{secret}</code>
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={() => void copyText(secret, "Secret")}>
          Copy
        </Button>
        <Button size="sm" variant="secondary" onClick={onDone}>
          I saved it
        </Button>
      </div>
    </div>
  );
}
