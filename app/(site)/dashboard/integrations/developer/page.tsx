"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { ConsolePanel } from "@/app/(site)/dashboard/integrations/developer/console-panel";
import { DeveloperWebhooksPanel } from "@/app/(site)/dashboard/integrations/developer/developer-webhooks";
import { KeysPanel } from "@/app/(site)/dashboard/integrations/developer/keys-panel";
import { LogsPanel } from "@/app/(site)/dashboard/integrations/developer/logs-panel";
import {
  API_BASE,
  copyText,
  keyMode,
  type Access,
  type ApiKeyRow,
} from "@/app/(site)/dashboard/integrations/developer/shared";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { cn } from "@/lib/utils";

type Usage = { total: number; successful: number; failed: number; test: number };
type Tab = "overview" | "keys" | "console" | "webhooks" | "logs" | "docs";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "keys", label: "API keys" },
  { id: "console", label: "Try it" },
  { id: "webhooks", label: "Webhooks" },
  { id: "logs", label: "Logs" },
  { id: "docs", label: "Docs and AI" },
];

export default function DeveloperPortalPage() {
  const me = useMe();
  const [tab, setTab] = useState<Tab>("overview");
  const access: Access = {
    live: Boolean(me.data?.merchantApi?.enabled),
    sandbox: Boolean(me.data?.merchantApi?.sandbox),
    webhooks: Boolean(me.data?.merchantApi?.webhooks),
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Developer API"
        description="Connect your website, CRM or ERP to PostBus."
        actions={
          <a href="/developers" target="_blank" rel="noreferrer" className={buttonVariants({ variant: "secondary", size: "sm" })}>
            Read the docs
          </a>
        }
      />
      {me.isLoading ? (
        <Skeleton className="h-64" />
      ) : me.isError ? (
        <EmptyState icon={KeyRound} title="Could not load your workspace" description="Refresh the page to try again." />
      ) : !access.live && !access.sandbox ? (
        <EmptyState icon={KeyRound} title="The API is not available right now" description="Contact PostBus support for access." />
      ) : (
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
          <TabsList className="h-auto max-w-full flex-wrap justify-start">
            {TABS.filter((item) => item.id !== "console" || access.sandbox).map((item) => (
              <TabsTrigger key={item.id} value={item.id}>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview">
            <Overview access={access} onOpen={setTab} />
          </TabsContent>
          <TabsContent value="keys">
            <KeysPanel access={access} />
          </TabsContent>
          <TabsContent value="console">
            <ConsolePanel />
          </TabsContent>
          <TabsContent value="webhooks">
            <DeveloperWebhooksPanel access={access} />
          </TabsContent>
          <TabsContent value="logs">
            <LogsPanel />
          </TabsContent>
          <TabsContent value="docs">
            <DocsPanel />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

function Overview({ access, onOpen }: { access: Access; onOpen: (tab: Tab) => void }) {
  const usage = useQuery({
    queryKey: ["merchant-api-usage"],
    queryFn: () => api<Usage>("/api/v1/merchant-api/usage"),
  });
  const keys = useQuery({
    queryKey: ["merchant-api-keys"],
    queryFn: () => api<{ items: ApiKeyRow[] }>("/api/v1/api-keys"),
  });
  const active = (keys.data?.items ?? []).filter((key) => key.status !== "REVOKED" && !key.revoked_at);
  const steps = [
    {
      done: active.some((key) => keyMode(key.key_prefix) === "test"),
      title: "Create a test key",
      text: "Test keys never book a real shipment.",
      action: "Create key",
      tab: "keys" as const,
    },
    {
      done: Boolean(usage.data && usage.data.total > 0),
      title: "Make your first call",
      text: "Create, book and track a test order in your browser.",
      action: "Try it",
      tab: "console" as const,
    },
    {
      done: active.some((key) => keyMode(key.key_prefix) === "live"),
      title: "Go live",
      text: access.live
        ? "Swap the test key for a live key. Your code stays the same."
        : "Ask PostBus support to turn on live access for this workspace.",
      action: access.live ? "Create live key" : null,
      tab: "keys" as const,
    },
  ];
  const stats = [
    { label: "Requests", value: usage.data?.total },
    { label: "Successful", value: usage.data?.successful },
    { label: "Errors", value: usage.data?.failed },
    { label: "In test mode", value: usage.data?.test },
  ];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Get started</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="divide-y divide-border">
            {steps.map((step, index) => (
              <li key={step.title} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
                    step.done ? "bg-emerald-100 text-emerald-800" : "bg-surface-soft text-ink"
                  )}
                >
                  {step.done ? <Check className="size-4" aria-label="Done" /> : index + 1}
                </span>
                <span className="min-w-0 flex-1 basis-56">
                  <span className="block font-medium">{step.title}</span>
                  <span className="block text-sm text-muted">{step.text}</span>
                </span>
                {step.action && !step.done ? (
                  <Button size="sm" variant={index === 0 ? "primary" : "secondary"} onClick={() => onOpen(step.tab)}>
                    {step.action}
                  </Button>
                ) : null}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Last 7 days</CardTitle>
        </CardHeader>
        <CardContent>
          {usage.isError ? (
            <p className="text-sm text-muted">Usage could not be loaded. Refresh to try again.</p>
          ) : (
            <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
              {stats.map((stat) => (
                <div key={stat.label}>
                  <dt className="text-sm text-muted">{stat.label}</dt>
                  <dd className="text-2xl font-semibold tabular-nums">
                    {stat.value === undefined ? "–" : stat.value.toLocaleString("en-IN")}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connection details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-28 text-muted">Base URL</span>
            <code className="min-w-0 break-all">{API_BASE}</code>
            <Button size="sm" variant="secondary" aria-label="Copy base URL" onClick={() => void copyText(API_BASE, "Base URL")}>
              <Copy className="size-4" />
            </Button>
          </div>
          <AccessRow label="Test mode" on={access.sandbox} />
          <AccessRow label="Live API" on={access.live} />
          <AccessRow label="Live webhooks" on={access.webhooks} />
        </CardContent>
      </Card>
    </div>
  );
}

function AccessRow({ label, on }: { label: string; on: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 text-muted">{label}</span>
      <Badge variant={on ? "success" : "default"}>{on ? "On" : "Off"}</Badge>
    </div>
  );
}

const DOWNLOADS = [
  { name: "postbus-skill.md", label: "AI skill file" },
  { name: "openapi.json", label: "OpenAPI file" },
  { name: "POSTBUS_API_REFERENCE.md", label: "API reference" },
  { name: "POSTBUS_AI_INTEGRATION_GUIDE.md", label: "AI guide" },
  { name: "GOOGLE_APPS_SCRIPT_EXAMPLE.md", label: "Google Sheets script" },
];

const GUIDES = [
  { href: "/developers/quickstart", label: "Quick start" },
  { href: "/developers/testing", label: "Test mode" },
  { href: "/developers/api-reference", label: "API reference" },
  { href: "/developers/rates", label: "Rates and PIN codes" },
  { href: "/developers/webhooks", label: "Verify webhooks" },
  { href: "/developers/integrations", label: "Integration guides" },
  { href: "/developers/build-with-ai", label: "Build with AI" },
];

const PROMPTS = [
  { kind: "sheets", label: "Google Sheets" },
  { kind: "crm", label: "CRM" },
  { kind: "erp", label: "ERP" },
  { kind: "custom", label: "Custom app" },
];

function DocsPanel() {
  const prompt = useQuery({
    queryKey: ["merchant-api-ai-prompt"],
    queryFn: () => api<{ prompts: Record<string, string> }>("/api/v1/merchant-api/ai-prompt?kind=all"),
  });

  async function download(name: string) {
    try {
      const doc = await api<{ content: string; name: string }>(`/api/v1/merchant-api/docs?name=${encodeURIComponent(name)}`);
      const url = URL.createObjectURL(new Blob([doc.content], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = doc.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not download the file.");
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Guides</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-2 text-sm">
          {GUIDES.map((guide) => (
            <a key={guide.href} href={guide.href} target="_blank" rel="noreferrer" className="text-brand underline underline-offset-2">
              {guide.label}
            </a>
          ))}
          <Link href="/dashboard/integrations/google-sheets" className="text-brand underline underline-offset-2">
            Google Sheets setup
          </Link>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Downloads</CardTitle>
          <CardDescription>Add the skill file to your AI tool. Import the OpenAPI file into Postman.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {DOWNLOADS.map((file) => (
            <Button key={file.name} size="sm" variant="secondary" onClick={() => void download(file.name)}>
              {file.label}
            </Button>
          ))}
        </CardContent>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Build with AI</CardTitle>
          <CardDescription>
            Paste a prompt into your AI tool along with the API reference. Never paste your API key.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {PROMPTS.map(({ kind, label }) => (
            <Button
              key={kind}
              size="sm"
              variant="secondary"
              disabled={!prompt.data}
              onClick={() => void copyText(prompt.data?.prompts[kind] ?? "", `${label} prompt`)}
            >
              <Copy className="size-4" />
              {label} prompt
            </Button>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
