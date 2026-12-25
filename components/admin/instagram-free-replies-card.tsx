"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { FreeReplies } from "@/lib/api/admin/instagram";
import { api } from "@/lib/hooks/use-api";

type Workspace = { id: string; name: string };

const KEY = ["admin", "instagram", "free-replies"];
const PATH = "/api/admin/instagram/free-replies";
const count = (value: number) => value.toLocaleString("en-IN");

/** Null when it is not a whole number from 0 to 10,000. Empty is not 0. */
export function parseFreeReplies(text: string): number | null {
  const plain = text.trim();
  return /^\d{1,5}$/.test(plain) && Number(plain) <= 10_000 ? Number(plain) : null;
}

export function InstagramFreeRepliesCard() {
  const client = useQueryClient();
  const saved = useQuery({ queryKey: KEY, queryFn: () => api<FreeReplies>(PATH) });
  const [everyone, setEveryone] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [own, setOwn] = useState("");
  const found = useQuery({
    queryKey: ["admin", "instagram", "find-workspace", term],
    queryFn: () => api<{ accounts: Workspace[] }>(`/api/admin/accounts?${new URLSearchParams({ q: term, pageSize: "10" })}`),
    enabled: term !== "",
  });

  const save = useMutation({
    mutationFn: (change: { organizationId: string | null; monthlyReplies: number | null }) =>
      api<FreeReplies>(PATH, { method: "PATCH", body: JSON.stringify(change) }),
    onSuccess: (data, change) => {
      client.setQueryData(KEY, data);
      if (change.organizationId === null) setEveryone(null);
      else {
        setWorkspace(null);
        setOwn("");
        setTerm("");
        setSearch("");
      }
      toast.success("Free replies saved.");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const submit = (event: FormEvent, organizationId: string | null, text: string) => {
    event.preventDefault();
    const monthlyReplies = parseFreeReplies(text);
    if (monthlyReplies === null) toast.error("Enter a whole number from 0 to 10,000.");
    else save.mutate({ organizationId, monthlyReplies });
  };

  if (saved.isError) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Instagram AI replies</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-error" role="alert">{saved.error.message}</p>
          <Button variant="secondary" onClick={() => saved.refetch()}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  const data = saved.data;
  const everyoneText = everyone ?? (data ? String(data.everyone) : "");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Instagram AI replies</CardTitle>
        <CardDescription>
          Free AI replies each workspace gets every month (India time). After that, each reply uses 1 AI credit or is paid from the wallet. Changes apply at once, also to this month.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => submit(event, null, everyoneText)}>
          <div className="space-y-1.5">
            <Label htmlFor="ig-free-everyone">Free replies a month for everyone</Label>
            <Input id="ig-free-everyone" inputMode="numeric" className="w-40" value={everyoneText} disabled={!data} onChange={(event) => setEveryone(event.target.value)} />
          </div>
          <Button type="submit" disabled={!data || save.isPending}>Save</Button>
        </form>

        <section className="space-y-3" aria-labelledby="ig-free-own">
          <div>
            <h3 id="ig-free-own" className="text-sm font-semibold">Workspaces with their own amount</h3>
            <p className="text-sm text-muted">This amount is used instead of the one for everyone. 0 means no free replies.</p>
          </div>
          {data?.workspaces.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {data.workspaces.map((row) => (
                <li key={row.organizationId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 break-words font-medium">{row.name}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums">{count(row.monthlyReplies)} a month</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`Change the amount of ${row.name}`}
                      onClick={() => {
                        setWorkspace({ id: row.organizationId, name: row.name });
                        setOwn(String(row.monthlyReplies));
                      }}
                    >
                      Change
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`Use the amount for everyone for ${row.name}`}
                      disabled={save.isPending}
                      onClick={() => save.mutate({ organizationId: row.organizationId, monthlyReplies: null })}
                    >
                      Use amount for everyone
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{data ? "None. Every workspace gets the amount above." : "Loading…"}</p>
          )}

          {workspace ? (
            <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => submit(event, workspace.id, own)}>
              <div className="space-y-1.5">
                <Label htmlFor="ig-free-one">Free replies a month for {workspace.name}</Label>
                <Input id="ig-free-one" inputMode="numeric" className="w-40" value={own} onChange={(event) => setOwn(event.target.value)} />
              </div>
              <Button type="submit" disabled={save.isPending}>Save</Button>
              <Button type="button" variant="secondary" onClick={() => setWorkspace(null)}>Cancel</Button>
            </form>
          ) : (
            <>
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  setTerm(search.trim());
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="ig-free-search">Give one workspace its own amount</Label>
                  <Input id="ig-free-search" className="w-64 max-w-full" placeholder="Workspace name" value={search} onChange={(event) => setSearch(event.target.value)} />
                </div>
                <Button type="submit" variant="secondary" disabled={!search.trim() || found.isFetching}>Find</Button>
              </form>
              {found.isError ? <p className="text-sm text-error" role="alert">{found.error.message}</p> : null}
              {found.data ? (
                found.data.accounts.length ? (
                  <ul className="flex flex-wrap gap-2" aria-label="Workspaces found">
                    {found.data.accounts.map((row) => (
                      <li key={row.id}>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setWorkspace({ id: row.id, name: row.name });
                            setOwn("");
                          }}
                        >
                          {row.name}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No workspace found.</p>
                )
              ) : null}
            </>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
