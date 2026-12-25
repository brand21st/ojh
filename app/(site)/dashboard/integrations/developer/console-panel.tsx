"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { toast } from "sonner";
import { CodeBlock } from "@/app/(site)/(marketing)/developers/docs-code";
import { API_BASE, Method, StatusCode } from "@/app/(site)/dashboard/integrations/developer/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import {
  CONSOLE_PRESETS,
  codeSamples,
  fillPath,
  idsFromResponse,
  type ConsoleIds,
} from "@/modules/merchant-api/console-presets";

type ConsoleResult = {
  status: number;
  duration_ms: number;
  body: unknown;
  pdf_base64: string | null;
};

type SendInput = { method: string; path: string; body?: unknown; idempotencyKey?: string };

function openPdf(base64: string) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "test-label.pdf";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ConsolePanel() {
  const queryClient = useQueryClient();
  const [presetId, setPresetId] = useState(CONSOLE_PRESETS[0].id);
  const preset = CONSOLE_PRESETS.find((item) => item.id === presetId) ?? CONSOLE_PRESETS[0];
  const [ids, setIds] = useState<ConsoleIds>({});
  const [path, setPath] = useState(preset.path);
  const [body, setBody] = useState(preset.body ? JSON.stringify(preset.body, null, 2) : "");

  const send = useMutation({
    mutationFn: (input: SendInput) =>
      api<ConsoleResult>("/api/v1/merchant-api/console", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: (result) => {
      const found = idsFromResponse(result.body);
      setIds((current) => ({ ...current, ...found }));
      // The user may already have opened the next example while this call was running.
      setPath((current) => fillPath(current, found));
      void queryClient.invalidateQueries({ queryKey: ["merchant-api-logs"] });
      void queryClient.invalidateQueries({ queryKey: ["merchant-api-usage"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  function choose(id: string) {
    const next = CONSOLE_PRESETS.find((item) => item.id === id);
    if (!next) return;
    setPresetId(id);
    setPath(fillPath(next.path, ids));
    setBody(next.body ? JSON.stringify(next.body, null, 2) : "");
    send.reset();
  }

  const missingId = path.includes("{");
  let parsed: unknown;
  let bodyError = false;
  if (preset.body) {
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      bodyError = true;
    }
  }

  function run() {
    send.mutate({
      method: preset.method,
      path,
      ...(preset.body ? { body: parsed } : {}),
      ...(preset.idempotent ? { idempotencyKey: crypto.randomUUID() } : {}),
    });
  }

  const result = send.data;

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <nav aria-label="Example requests" className="flex gap-1 overflow-x-auto lg:flex-col">
        {CONSOLE_PRESETS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={item.id === presetId}
            onClick={() => choose(item.id)}
            className={cn(
              "flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-3 text-left text-sm transition-colors",
              item.id === presetId ? "bg-surface-soft font-medium text-ink" : "text-muted hover:bg-surface-soft"
            )}
          >
            <Method method={item.method} />
            {item.label}
          </button>
        ))}
      </nav>

      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>{preset.label}</CardTitle>
            <CardDescription>{preset.hint}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="console-path">Path</Label>
              <div className="flex items-center gap-2">
                <Method method={preset.method} />
                <Input
                  id="console-path"
                  className="font-mono text-[13px]"
                  value={path}
                  onChange={(event) => setPath(event.target.value.trim())}
                />
              </div>
              {missingId ? (
                <p className="text-sm text-amber-800">
                  {path.includes("{shipmentId}")
                    ? "Run “Create order” and “Book shipment” first. The ID fills in for you."
                    : "Run “Create order” first. The ID fills in for you."}
                </p>
              ) : null}
            </div>
            {preset.body ? (
              <div className="space-y-2">
                <Label htmlFor="console-body">JSON body</Label>
                <Textarea
                  id="console-body"
                  spellCheck={false}
                  rows={Math.min(12, body.split("\n").length + 1)}
                  className="font-mono text-[13px] leading-6"
                  value={body}
                  aria-invalid={bodyError}
                  onChange={(event) => setBody(event.target.value)}
                />
                {bodyError ? <p className="text-sm text-red-700">This is not valid JSON.</p> : null}
              </div>
            ) : null}
            <Button disabled={missingId || bodyError || send.isPending} onClick={run}>
              <Play className="size-4" />
              {send.isPending ? "Sending…" : "Send test request"}
            </Button>
          </CardContent>
        </Card>

        {result ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-3">
                Response <StatusCode status={result.status} />
                <span className="text-sm font-normal text-muted">{result.duration_ms} ms</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {result.pdf_base64 ? (
                <Button variant="secondary" onClick={() => openPdf(result.pdf_base64 as string)}>
                  Download test label
                </Button>
              ) : (
                <CodeBlock samples={[{ label: "JSON", code: JSON.stringify(result.body, null, 2) }]} />
              )}
            </CardContent>
          </Card>
        ) : null}

        <div className="space-y-2">
          <p className="text-sm font-medium">Same call from your code</p>
          <CodeBlock
            samples={codeSamples({
              base: API_BASE,
              method: preset.method,
              path,
              body: preset.body ? (bodyError ? preset.body : parsed) : undefined,
              idempotent: preset.idempotent,
            })}
          />
        </div>
      </div>
    </div>
  );
}
