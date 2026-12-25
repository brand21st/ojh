"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Plug } from "lucide-react";
import { toast } from "sonner";
import { copyText } from "@/app/(site)/dashboard/integrations/developer/shared";
import { PageHeader } from "@/components/dashboard/page-header";
import { AI_CONNECTIONS_QUERY, type AiConnectionsResponse } from "@/components/integrations/ai-connect-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";

type Connection = AiConnectionsResponse["items"][number];

// Menu names checked on 2026-12-25 in the OpenAI and Claude help centres.
const APPS = [
  {
    name: "ChatGPT",
    steps: [
      "Open ChatGPT in your web browser and go to Plugins.",
      "Select the plus button, then “Add custom MCP server”.",
      "Name it PostBus and paste the link under Connection. Choose OAuth for authentication.",
      "Tick “I understand and want to continue”, then select “Create as a plugin”.",
      "Sign in to PostBus and choose Allow.",
      "Start a new chat, type @ and pick PostBus.",
    ],
    note: "If you do not see “Add custom MCP server”, your ChatGPT plan or workspace does not allow it. On ChatGPT Business, an admin adds it.",
  },
  {
    name: "Claude",
    steps: [
      "Open Claude and go to the Connectors page.",
      "Select “+ Add”, then “Add custom connector”.",
      "Paste the link and select Continue. Name it PostBus.",
      "Keep OAuth and “Claude's OAuth client (CIMD)”, then select Add.",
      "Select Connect, sign in to PostBus and choose Allow.",
    ],
    note: "The free Claude plan allows one custom connector. On Team and Enterprise, an owner adds it first.",
  },
];

const QUESTIONS = [
  "Which bookings failed today, and why?",
  "Where is order 1099?",
  "What does a 500 g parcel to 682001 cost?",
];

export default function AiConnectionsPage() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Connection | null>(null);
  const query = useQuery(AI_CONNECTIONS_QUERY);

  const disconnect = useMutation({
    mutationFn: (connection: Connection) =>
      api<{ id: string }>(`/api/v1/ai-connections/${connection.id}`, { method: "DELETE" }),
    onSuccess: (_data, connection) => toast.success(`${connection.app} disconnected.`),
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => {
      setPending(null);
      void queryClient.invalidateQueries({ queryKey: AI_CONNECTIONS_QUERY.queryKey });
    },
  });

  const url = query.data?.url;
  const items = query.data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="ChatGPT and Claude"
        description="Ask about your orders, parcels and rates from ChatGPT or Claude. View-only: they cannot book, edit or cancel anything."
      />

      {query.isLoading ? (
        <Skeleton className="h-64" />
      ) : query.isError ? (
        <EmptyState icon={Plug} title="Could not load your connections" description={query.error.message} />
      ) : (
        <>
          {url ? (
            <>
              <Card>
                <CardHeader>
                  <CardTitle>Your PostBus link</CardTitle>
                  <CardDescription>Paste this link into ChatGPT or Claude. Everyone uses the same link.</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <code className="min-w-0 flex-1 break-all rounded-[var(--radius-input)] border border-border bg-card px-3 py-2.5 text-sm">
                    {url}
                  </code>
                  <Button onClick={() => void copyText(url, "Link")}>
                    <Copy aria-hidden className="size-4" />
                    Copy link
                  </Button>
                </CardContent>
              </Card>

              <div className="grid gap-6 lg:grid-cols-2">
                {APPS.map((app) => (
                  <Card key={app.name}>
                    <CardHeader>
                      <CardTitle>Connect {app.name}</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <ol className="list-decimal space-y-2 pl-5 text-sm">
                        {app.steps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                      <p className="text-xs text-muted">{app.note}</p>
                    </CardContent>
                  </Card>
                ))}
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>Try asking</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                  <ul className="list-disc space-y-2 pl-5">
                    {QUESTIONS.map((question) => (
                      <li key={question}>{question}</li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted">
                    The app you connect can see customer names, cities, states and PIN codes. It never gets phone numbers,
                    email addresses or street addresses. Gemini is not available in India yet.
                  </p>
                </CardContent>
              </Card>
            </>
          ) : (
            <EmptyState
              icon={Plug}
              title="Not open for this workspace yet"
              description="New ChatGPT and Claude connections are not available here right now."
            />
          )}

          {items.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Connected apps</CardTitle>
              </CardHeader>
              <CardContent className="divide-y divide-border">
                {items.map((item) => (
                  <div key={item.id} className="flex items-center gap-3 py-4 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="font-medium">{item.app}</p>
                      <p className="text-xs text-muted">
                        {item.mine ? "You" : item.member_name} · Connected {formatDate(item.created_at, true)} ·{" "}
                        {item.last_used_at ? `Last used ${formatDate(item.last_used_at, true)}` : "Not used yet"}
                      </p>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => setPending(item)}>
                      Disconnect
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </>
      )}

      <Dialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {pending?.app}?</DialogTitle>
            <DialogDescription>
              {pending?.app} stops seeing this workspace immediately. To use it again, connect it again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button disabled={disconnect.isPending} onClick={() => pending && disconnect.mutate(pending)}>
              Disconnect
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
