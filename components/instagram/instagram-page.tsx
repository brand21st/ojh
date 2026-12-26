"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, ChevronDown, Loader2, Plug } from "lucide-react";
import { toast } from "sonner";
import { InstagramLogo } from "@/components/brand/instagram-logo";
import { PageHeader } from "@/components/dashboard/page-header";
import { AiSettings, type Draft } from "@/components/instagram/ai-settings";
import { Analytics, toDays } from "@/components/instagram/analytics";
import { Campaigns } from "@/components/instagram/campaign-list";
import { Chats } from "@/components/instagram/chats";
import { useLeaveGuard } from "@/components/instagram/leave-guard";
import { Overview } from "@/components/instagram/overview";
import { ConnectButton, INSTAGRAM_QUERY, InstagramStatus, LoadError, Notice, putInCache, type InstagramConnection } from "@/components/instagram/shared";
import { NO_STORY_DRAFT, StoryRules, type StoryDraft } from "@/components/instagram/story-rules";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { ApiError, api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";

const SWITCH_STEPS = [
  "Open the Instagram app and go to Settings and activity.",
  "Tap Account type and tools, then Switch to professional account.",
  "Choose a category, then Business or Creator. It is free.",
  "Open Account privacy and turn off Private account.",
];

function SwitchSteps() {
  return (
    <ol className="list-decimal space-y-1 pl-5">
      {SWITCH_STEPS.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

/** How the login ended, from `?instagram=` in the address. */
const OUTCOMES: Record<string, { title: string; text?: string; steps?: boolean }> = {
  cancelled: { title: "You cancelled the Instagram login", text: "Nothing was connected. Press Connect to try again." },
  expired: { title: "The Instagram login took too long", text: "Press Connect to start again. Finish within 10 minutes, in the same browser." },
  login_failed: { title: "Instagram did not finish the login", text: "Nothing was changed. Wait a minute and press Connect again." },
  permissions: {
    title: "Instagram did not give PostBus all permissions",
    text: "PostBus needs access to both your messages and your comments. Connect again and leave every permission on.",
  },
  personal: { title: "This is a personal Instagram account", text: "Instagram allows this only for professional accounts. Switch it, then connect again:", steps: true },
  taken: {
    title: "This Instagram account is connected to another PostBus workspace",
    text: "Disconnect it there first, then connect it here.",
  },
  other_account: {
    title: "Another Instagram account is connected here",
    text: "Disconnect that account first, then connect the new one.",
  },
  signed_out: { title: "You were signed out of PostBus", text: "Nothing was connected. Press Connect to try again." },
  not_allowed: { title: "You cannot connect Instagram", text: "Ask an owner or admin of this workspace to connect it." },
  failed: { title: "Instagram could not be connected", text: "Something went wrong on our side. Try again in a few minutes." },
};

function Outcome({ code, connection }: { code: string | null; connection: InstagramConnection | null }) {
  if (code === "connected" && connection?.status === "CONNECTED") {
    return (
      <Notice tone="success" icon={CheckCircle2} title={`Connected to @${connection.username}`}>
        <p>{connection.aiOn ? "AI replies are on." : "Try the AI first, then turn on AI replies."}</p>
      </Notice>
    );
  }
  const outcome = code && Object.hasOwn(OUTCOMES, code) ? OUTCOMES[code] : null;
  if (!outcome) return null;
  return (
    <Notice title={outcome.title}>
      {outcome.text ? <p>{outcome.text}</p> : null}
      {outcome.steps ? <SwitchSteps /> : null}
    </Notice>
  );
}

function ConnectPanel({ canManage }: { canManage: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">
          <InstagramLogo />
        </CardTitle>
        <CardDescription>
          Customers who message you get an answer from AI, with your products, prices and a Buy now button that opens your Mini Store.
          With a campaign, people who comment on your posts get a DM with your products.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <div className="space-y-2">
          <p className="font-medium text-ink">Before you connect</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>Your Instagram account must be a professional account (Business or Creator).</li>
            <li>It must be public, not private.</li>
            <li>On the Instagram screen, leave every permission on. PostBus needs your messages and comments.</li>
          </ul>
        </div>
        <details className="group rounded-xl border border-border px-4">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-2 font-medium text-ink">
            How to switch to a public professional account
            <ChevronDown aria-hidden className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" />
          </summary>
          <div className="pb-4">
            <SwitchSteps />
          </div>
        </details>
        {canManage ? (
          <>
            <ConnectButton />
            <p className="text-xs text-muted">Nothing is sent until you turn on AI replies, campaign replies or story replies, or launch a campaign.</p>
          </>
        ) : (
          <p className="text-muted">Ask an owner or admin of this workspace to connect Instagram.</p>
        )}
      </CardContent>
    </Card>
  );
}

function DisconnectButton({ username }: { username: string | null }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const disconnect = useMutation({
    mutationFn: () => api<InstagramView>("/api/v1/instagram/disconnect", { method: "POST" }),
    onSuccess: async (view) => {
      await putInCache(queryClient, INSTAGRAM_QUERY.queryKey, view);
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      setOpen(false);
      toast.success("Instagram disconnected.");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <>
      <Button variant="secondary" size="sm" className="max-sm:h-11" onClick={() => setOpen(true)}>
        Disconnect
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {username ? `@${username}` : "Instagram"}?</DialogTitle>
            <DialogDescription>
              PostBus stops answering at once, and new messages no longer arrive here. Your existing chats stay. If you
              connect a different account, they are hidden until you connect this one again. Campaigns stop too. After you connect
              again, turn on AI replies, campaign replies and story replies again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
              {disconnect.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
              Disconnect
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Add a tab here and its content below. `manage`: only for members who may change integrations. */
const TABS = [
  { value: "overview", label: "Overview", manage: false },
  { value: "campaigns", label: "Campaigns", manage: false },
  { value: "stories", label: "Stories", manage: true },
  { value: "analytics", label: "Analytics", manage: false },
  { value: "chats", label: "Chats", manage: false },
  { value: "settings", label: "AI settings", manage: true },
] as const;
type Tab = (typeof TABS)[number]["value"];

export function InstagramPage() {
  const me = useMe();
  const params = useSearchParams();
  const query = useQuery({
    ...INSTAGRAM_QUERY,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
    // A plan can end or a balance run out while someone answers chats.
    refetchInterval: 60_000,
  });
  const [outcome, setOutcome] = useState(() => params.get("instagram"));
  // Kept here, so that looking at another tab does not lose what was typed.
  const [draft, setDraft] = useState<Draft>({});
  const [storyDraft, setStoryDraft] = useState<StoryDraft>(NO_STORY_DRAFT);
  const guard = useLeaveGuard(params.toString());

  function go(changes: Record<string, string | null>, how: "push" | "replace" = "replace") {
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const address = `${window.location.pathname}${next.size ? `?${next}` : ""}`;
    if (how === "push") window.history.pushState(null, "", address);
    else window.history.replaceState(null, "", address);
  }

  // The message belongs to one login. A reload or a shared address must not show it again.
  const returned = params.has("instagram");
  useEffect(() => {
    if (returned) go({ instagram: null });
  }, [returned]);

  const view = query.data;
  const connection = view?.connection ?? null;
  const live = connection !== null && connection.status !== "DISCONNECTED";
  const canManage = meCan(me.data, "integrations.manage");
  const tabs = TABS.filter((item) => !item.manage || (canManage && live));
  const wanted = params.get("tab");
  const tab: Tab = tabs.find(({ value }) => value === wanted)?.value ?? "overview";
  const openTab = (value: string, changes: Record<string, string | null> = {}) =>
    guard.ask(() => {
      setOutcome(null);
      go({ tab: value, chat: null, campaign: null, edit: null, days: null, ...changes });
    });

  const header = (
    <>
      {canManage ? (
        <Link href="/dashboard/integrations" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted hover:text-foreground sm:min-h-0">
          <ArrowLeft aria-hidden className="size-4" />
          Integrations
        </Link>
      ) : null}
      <PageHeader
        title="Instagram"
        description={live && connection.username ? `@${connection.username}` : "Answer Instagram messages and send your products in the chat."}
        actions={
          live ? (
            <>
              <InstagramStatus status={connection.status} />
              {canManage ? <DisconnectButton username={connection.username} /> : null}
            </>
          ) : null
        }
      />
    </>
  );

  if (query.isPending) {
    return (
      <div className="space-y-6" aria-busy="true">
        {header}
        <span className="sr-only" role="status">Loading Instagram</span>
        <Skeleton className="h-11 w-full max-w-sm" />
        <Skeleton className="h-56" />
      </div>
    );
  }
  if (query.error && !view) {
    const status = query.error instanceof ApiError ? query.error.status : 0;
    return (
      <div className="space-y-6">
        {header}
        {status === 404 ? (
          <EmptyState icon={Plug} title="Not open for this workspace yet" description="Instagram is not available here right now." />
        ) : status === 403 ? (
          <EmptyState icon={Plug} title="You cannot open Instagram" description="Ask an owner or admin to give you access to Instagram." />
        ) : (
          <Card>
            <LoadError what="Instagram" onRetry={() => void query.refetch()} />
          </Card>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}
      <Outcome code={outcome} connection={connection} />
      {connection?.status === "RECONNECT_NEEDED" ? (
        <Notice title="Reconnect needed" action={canManage ? <ConnectButton label="Reconnect" /> : null}>
          <p>
            PostBus lost access to your Instagram account, so nothing is answered and new messages do not arrive here.
            {canManage ? " Log in to Instagram again to go on." : " Ask an owner or admin to reconnect it."}
          </p>
        </Notice>
      ) : null}
      {live ? null : <ConnectPanel canManage={canManage} />}
      {connection && view ? (
        <Tabs value={tab} onValueChange={(value) => openTab(value)}>
          <TabsList className="h-auto max-w-full overflow-x-auto" aria-label="Instagram">
            {tabs.map((item) => (
              <TabsTrigger key={item.value} value={item.value} className="min-h-11 sm:min-h-9">
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview">
            <Overview view={view} connection={connection} canManage={canManage && live} onTry={() => openTab("settings")} onAnalytics={(days) => openTab("analytics", { days })} />
          </TabsContent>
          <TabsContent value="campaigns">
            <Campaigns
              view={view}
              connection={connection}
              canManage={canManage}
              campaignId={params.get("campaign")}
              editing={params.get("edit") === "1"}
              onOpen={(id, how, editing) => go({ campaign: id, edit: editing ? "1" : null }, how)}
              guard={guard}
            />
          </TabsContent>
          <TabsContent value="stories">
            <StoryRules view={view} connection={connection} draft={storyDraft} setDraft={setStoryDraft} guard={guard} />
          </TabsContent>
          <TabsContent value="analytics">
            <Analytics
              connection={connection}
              canManage={canManage}
              days={toDays(params.get("days"))}
              onDays={(days) => go({ days })}
              onOpenCampaign={(id) => go({ tab: "campaigns", campaign: id, days: null }, "push")}
            />
          </TabsContent>
          <TabsContent value="chats">
            <Chats
              view={view}
              connection={connection}
              canManage={canManage}
              chatId={params.get("chat")}
              onOpen={(id) => go({ chat: id }, id ? "push" : "replace")}
            />
          </TabsContent>
          <TabsContent value="settings">
            <AiSettings connection={connection} storeProblem={view.storeProblem} draft={draft} setDraft={setDraft} />
          </TabsContent>
        </Tabs>
      ) : null}
      {guard.dialog}
    </div>
  );
}
