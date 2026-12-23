"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import {
  keyMode,
  ModeBadge,
  ModeSwitch,
  SecretReveal,
  type Access,
  type ApiKeyRow,
  type ApiMode,
} from "@/app/(site)/dashboard/integrations/developer/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";

const SCOPES = [
  { id: "orders:read", hint: "List and view orders" },
  { id: "orders:write", hint: "Create and edit orders. Does not book" },
  { id: "shipments:read", hint: "List and view shipments" },
  { id: "shipments:book", hint: "Book with India Post" },
  { id: "tracking:read", hint: "Read tracking events" },
  { id: "labels:read", hint: "Download label PDFs" },
  { id: "rates:read", hint: "Get shipping rates and check PIN codes" },
  { id: "webhooks:read", hint: "View webhooks and deliveries" },
  { id: "webhooks:manage", hint: "Create, edit and test webhooks" },
] as const;

const DEFAULT_SCOPES = ["orders:read", "orders:write", "shipments:read", "shipments:book", "tracking:read", "labels:read", "rates:read"];

const EXPIRY = [
  { value: "", label: "No expiry" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
];

type Pending = { action: "rotate" | "revoke"; key: ApiKeyRow };

export function KeysPanel({ access }: { access: Access }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [mode, setMode] = useState<ApiMode>(access.sandbox ? "test" : "live");
  const [scopes, setScopes] = useState<string[]>(DEFAULT_SCOPES);
  const [expiry, setExpiry] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const keys = useQuery({
    queryKey: ["merchant-api-keys"],
    queryFn: () => api<{ items: ApiKeyRow[] }>("/api/v1/api-keys"),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["merchant-api-keys"] });
  const onError = (error: Error) => toast.error(error.message);

  const create = useMutation({
    mutationFn: () =>
      api<ApiKeyRow & { secret: string }>("/api/v1/api-keys", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          scopes,
          mode,
          expiresAt: expiry ? new Date(Date.now() + Number(expiry) * 86_400_000).toISOString() : null,
        }),
      }),
    onSuccess: (data) => {
      setSecret(data.secret);
      setName("");
      void refresh();
    },
    onError,
  });

  const confirm = useMutation({
    mutationFn: async ({ action, key }: Pending) =>
      action === "rotate"
        ? api<{ secret: string }>(`/api/v1/api-keys/${key.id}/rotate`, { method: "POST" })
        : api<{ secret?: string }>(`/api/v1/api-keys/${key.id}`, { method: "DELETE" }),
    onSuccess: (data, { action }) => {
      if (data.secret) setSecret(data.secret);
      toast.success(action === "rotate" ? "New secret created." : "API key revoked.");
      setPending(null);
      void refresh();
    },
    onError,
  });

  const modeClosed = mode === "live" ? !access.live : !access.sandbox;
  const items = keys.data?.items ?? [];

  return (
    <div className="space-y-4">
      {secret ? <SecretReveal secret={secret} label="API key" onDone={() => setSecret(null)} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>Create API key</CardTitle>
          <CardDescription>
            Start with a test key. Test orders are never real and are never sent to India Post.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <ModeSwitch value={mode} onChange={setMode} label="Key mode" />
          {modeClosed ? (
            <p className="text-sm text-muted">
              {mode === "live"
                ? "Live access is not on for this workspace yet. Build with a test key, then ask PostBus support to turn on live access."
                : "Test mode is not available right now."}
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="key-name">Name</Label>
              <Input
                id="key-name"
                value={name}
                maxLength={80}
                placeholder="Website checkout"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="key-expiry">Expires</Label>
              <select
                id="key-expiry"
                value={expiry}
                onChange={(event) => setExpiry(event.target.value)}
                className="h-11 w-full rounded-[var(--radius-input)] border border-border bg-card px-3 text-sm"
              >
                {EXPIRY.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <fieldset>
            <legend className="mb-3 text-sm font-medium">Permissions</legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {SCOPES.map((scope) => (
                <label key={scope.id} className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <Checkbox
                    className="mt-0.5"
                    checked={scopes.includes(scope.id)}
                    onCheckedChange={() =>
                      setScopes((current) =>
                        current.includes(scope.id)
                          ? current.filter((item) => item !== scope.id)
                          : [...current, scope.id]
                      )
                    }
                  />
                  <span>
                    <span className="font-mono text-[13px] font-medium">{scope.id}</span>
                    <span className="block text-muted">{scope.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <Button
            disabled={modeClosed || !name.trim() || !scopes.length || create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending ? "Creating…" : `Create ${mode} key`}
          </Button>
        </CardContent>
      </Card>

      {keys.isLoading ? (
        <Skeleton className="h-40" />
      ) : keys.isError ? (
        <EmptyState icon={KeyRound} title="Could not load API keys" description={keys.error.message} />
      ) : !items.length ? (
        <EmptyState icon={KeyRound} title="No API keys yet" description="Create a test key above to make your first call." />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Your keys</CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            {items.map((key) => {
              const revoked = key.status === "REVOKED" || Boolean(key.revoked_at);
              const expired = Boolean(key.expires_at && new Date(key.expires_at) <= new Date());
              return (
                <div key={key.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 md:flex-row md:items-center">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      {key.name}
                      <ModeBadge mode={keyMode(key.key_prefix)} />
                      {revoked ? <Badge variant="error">Revoked</Badge> : expired ? <Badge>Expired</Badge> : null}
                    </div>
                    <p className="break-all font-mono text-xs text-muted">{key.key_prefix}…</p>
                    <p className="text-xs text-muted">{key.scopes?.join(", ") || "No permissions"}</p>
                    <p className="text-xs text-muted">
                      Created {formatDate(key.created_at, true)} ·{" "}
                      {key.last_used_at ? `Last used ${formatDate(key.last_used_at, true)}` : "Never used"}
                      {key.expires_at ? ` · Expires ${formatDate(key.expires_at)}` : ""}
                    </p>
                  </div>
                  {revoked ? null : (
                    <div className="flex gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setPending({ action: "rotate", key })}>
                        Rotate
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setPending({ action: "revoke", key })}>
                        Revoke
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      <Dialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {pending?.action === "rotate" ? "Rotate" : "Revoke"} {pending?.key.name}?
            </DialogTitle>
            <DialogDescription>
              {pending?.action === "rotate"
                ? "The current secret stops working immediately. Update your integration with the new one."
                : "Integrations using this key stop working immediately."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button disabled={confirm.isPending} onClick={() => pending && confirm.mutate(pending)}>
              {pending?.action === "rotate" ? "Rotate key" : "Revoke key"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
