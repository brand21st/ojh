"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Copy, CopyPlus, ExternalLink, EyeOff, Loader2, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { MAX_PAGES, PAGE_TEXT_LIMITS, pagePath } from "@/modules/storefront/pages/content";
import { sectionsNeedFacts } from "@/modules/storefront/pages/facts";
import type { StorePageSummary } from "@/modules/storefront/pages/service";
import { RetryButton, TextField, focusFirst, useRetry } from "./parts";
import { Panel } from "./settings-panels";
import { useCanEditStore, useStorefront, type Storefront } from "./use-store-builder";
import { useStorePageMutations, useStorePages, type useStoreFacts, type NewStorePage, type StorePageList } from "./use-store-pages";

type ReadyMade = StorePageList["readyMade"][number];

const READY_MADE_ORDER = ["about", "contact", "faq"] as const;
const TEMPLATES = [
  { value: "blank", label: "Blank page", hint: "Start empty and add your own sections." },
  { value: "landing", label: "Landing page", hint: "For ads and offers: a headline, trust badges, a collection and common questions." },
] as const;
type Template = (typeof TEMPLATES)[number]["value"];

const PANEL_ID = "store-pages";
const ADD_BUTTON_ID = "store-pages-add";
const menuButtonId = (id: string) => `store-page-menu-${id}`;
const editorPath = (id: string) => `/dashboard/store-builder/pages/${id}`;
const reason = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");

const TONES = {
  neutral: "bg-zinc-500/10 text-muted",
  live: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  changed: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  hidden: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
};
/** The public address of a live page, or null when shoppers can't open it. */
export function publicPageUrl(store: Pick<Storefront, "published" | "storeUrl"> | undefined, page: Pick<StorePageSummary, "status" | "slug">) {
  return store?.published && store.storeUrl && page.status === "live" ? `${store.storeUrl.replace(/\/$/, "")}${pagePath(page.slug)}` : null;
}

function pageStatus(page: Pick<StorePageSummary, "status" | "hasUnpublishedChanges">): { label: string; tone: keyof typeof TONES } {
  if (page.status === "hidden") return { label: "Hidden", tone: "hidden" };
  if (page.status === "draft") return { label: "Draft", tone: "neutral" };
  return page.hasUnpublishedChanges ? { label: "Live · unpublished changes", tone: "changed" } : { label: "Live", tone: "live" };
}

async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast.success("Page link copied.");
  } catch {
    toast.error("Could not copy the link.");
  }
}

/** Runs one change per key at a time, so a double click counts once. */
function useBusy() {
  const running = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  async function run(key: string, work: () => Promise<void>) {
    if (running.current.has(key)) return;
    running.current.add(key);
    setBusy(new Set(running.current));
    try {
      await work();
    } finally {
      running.current.delete(key);
      setBusy(new Set(running.current));
    }
  }
  return { busy, run };
}

export function StorePagesPanel() {
  const router = useRouter();
  const { canWrite, loading: roleLoading, failed: roleFailed, retry: retryRole } = useCanEditStore();
  const list = useStorePages();
  const store = useStorefront();
  const { create, hide, duplicate, remove } = useStorePageMutations();
  const { busy, run } = useBusy();
  const listRetry = useRetry(list.refetch);
  const roleRetry = useRetry(retryRole);
  const storeRetry = useRetry(store.refetch);
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const openedBy = useRef<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const pages = list.data?.pages ?? [];
  const full = pages.length >= MAX_PAGES;
  const deleting = pages.find((page) => page.id === deletingId);

  const change = (key: string, work: () => Promise<void>) =>
    void run(key, async () => {
      try {
        await work();
      } catch (error) {
        toast.error(reason(error));
      }
    });
  async function createAndOpen(input: NewStorePage) {
    const { id } = await create.mutateAsync(input);
    if (mounted.current) router.push(editorPath(id));
  }

  /** The dialogs open without a trigger, so nothing would get focus when they close. */
  function returnFocus(event: Event) {
    event.preventDefault();
    focusFirst(openedBy.current, ADD_BUTTON_ID, `${PANEL_ID}-title`);
  }

  const readyMadeRow = (item: ReadyMade) => (
    <PageRow key={item.kind} title={item.title} status={{ label: "Ready-made draft", tone: "neutral" }} busy={busy.has(item.kind)}>
      {canWrite ? (
        <Button type="button" size="xs" variant="secondary" className="max-sm:min-h-11 max-sm:min-w-11 aria-disabled:opacity-50" disabled={full} aria-disabled={busy.has(item.kind) || undefined} aria-label={`Open ${item.title}`}
          onClick={() => change(item.kind, () => createAndOpen({ kind: item.kind }))}>
          Open
        </Button>
      ) : null}
    </PageRow>
  );

  function pageRow(page: StorePageSummary) {
    const title = page.title || "Untitled page";
    const working = busy.has(page.id);
    const url = publicPageUrl(store.data, page);
    return (
      <PageRow key={page.id} title={title} address={pagePath(page.slug)} status={pageStatus(page)} busy={working}>
        {canWrite ? <Link href={editorPath(page.id)} aria-label={`Edit ${title}`} className={cn(buttonVariants({ size: "xs", variant: "secondary" }), "max-sm:min-h-11 max-sm:min-w-11")}>Edit</Link>
          : !roleLoading ? <Link href={editorPath(page.id)} aria-label={`See details of ${title}`} className={cn(buttonVariants({ size: "xs", variant: "secondary" }), "max-sm:min-h-11 max-sm:min-w-11")}>See details</Link> : null}
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" aria-label={`View ${title}`} className={cn(buttonVariants({ size: "xs", variant: "secondary" }), "max-sm:min-h-11 max-sm:min-w-11")}>
            View<ExternalLink className="size-3.5" aria-hidden />
          </a>
        ) : null}
        {canWrite || url ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button id={menuButtonId(page.id)} type="button" size="icon-xs" variant="ghost" className="max-sm:size-11" aria-label={`More actions for ${title}`}><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {url ? <MenuItem icon={<Copy />} onSelect={() => void copyLink(url)}>Copy link</MenuItem> : null}
              {canWrite ? (
                <>
                  <MenuItem icon={<CopyPlus />} disabled={working || full} hint={full ? `${MAX_PAGES} pages is the limit` : undefined}
                    onSelect={() => change(page.id, async () => {
                      const copy = await duplicate.mutateAsync(page.id);
                      toast.success(`“${copy.title}” added as a draft.`);
                    })}>
                    Duplicate
                  </MenuItem>
                  {page.status === "live" ? (
                    <MenuItem icon={<EyeOff />} disabled={working}
                      onSelect={() => change(page.id, async () => {
                        await hide.mutateAsync(page.id);
                        toast.success("Page hidden. Its content is kept.");
                      })}>
                      Hide
                    </MenuItem>
                  ) : null}
                  <MenuItem icon={<Trash2 />} disabled={working} className="text-red-600 dark:text-red-400" onSelect={() => { openedBy.current = menuButtonId(page.id); setDeletingId(page.id); }}>Delete</MenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </PageRow>
    );
  }

  return (
    <Panel
      id={PANEL_ID}
      title="Pages"
      description="Tell customers who you are, how to reach you and what you offer. Each page goes live on its own when you publish it."
      actions={canWrite && list.data ? (
        <Button id={ADD_BUTTON_ID} type="button" size="xs" className="max-sm:min-h-11" disabled={full} aria-describedby={full ? "store-pages-limit" : undefined} onClick={() => { openedBy.current = ADD_BUTTON_ID; setAdding(true); }}><Plus />Add page</Button>
      ) : null}
    >
      {!list.data ? (
        list.isError || listRetry.retrying ? (
          <div role="alert" className="rounded-lg bg-surface-soft p-6 text-center">
            <AlertTriangle className="mx-auto size-6 text-amber-500" aria-hidden />
            <p className="mt-2 text-sm font-semibold">Could not load your pages.</p>
            <p className="mt-1 text-xs text-muted">Your pages are safe. Check your connection and try again.</p>
            <RetryButton size="sm" className="mt-3" retry={listRetry} />
          </div>
        ) : (
          <div role="status" aria-label="Loading pages" className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
        )
      ) : (
        <div className="space-y-3">
          {list.isError ? <Notice retry={listRetry}>Could not refresh this list, so it may be out of date.</Notice> : null}
          {canWrite && full ? <p id="store-pages-limit" className="rounded-md bg-surface-soft px-2 py-1.5 text-xs text-muted">You have {pages.length} pages, the most a store can have. Delete one to add another.</p> : null}
          {roleFailed || (roleLoading && roleRetry.retrying) ? (
            <Notice retry={roleRetry}>Could not check whether you can change pages.</Notice>
          ) : !roleLoading && !canWrite ? <p className="rounded-md bg-surface-soft px-2 py-1.5 text-xs text-muted">You can see the store’s pages. Ask an owner, admin or manager to make changes.</p> : null}
          {pages.some((page) => page.status === "live") ? (
            store.data ? (
              !store.data.published ? (
                <Notice>Your store is hidden, so customers can’t open these pages. Turn on Store visible in <Link href="/dashboard/store-builder/settings" className="font-medium underline">Settings</Link>.</Notice>
              ) : !store.data.storeUrl ? (
                <Notice>Your store has no address yet, so its pages have no link. Set one in <Link href="/dashboard/store-builder/domains" className="font-medium underline">Domains</Link>.</Notice>
              ) : null
            ) : store.isError || storeRetry.retrying ? (
              <Notice retry={storeRetry}>Could not load your store address, so page links are missing.</Notice>
            ) : null
          ) : null}
          <ul className="divide-y divide-border rounded-lg border border-border">
            {READY_MADE_ORDER.map((kind) => {
              const page = pages.find((item) => item.kind === kind);
              const suggestion = list.data.readyMade.find((item) => item.kind === kind);
              return page ? pageRow(page) : suggestion ? readyMadeRow(suggestion) : null;
            })}
            {pages.filter((page) => page.kind === "custom").map(pageRow)}
          </ul>
        </div>
      )}

      <Dialog open={adding} onOpenChange={(open) => !busy.has("new") && setAdding(open)}>
        <DialogContent onCloseAutoFocus={returnFocus}>
          <DialogHeader>
            <DialogTitle>Add a page</DialogTitle>
            <DialogDescription>It starts as a draft. Customers see it only after you publish it.</DialogDescription>
          </DialogHeader>
          <AddPageForm busy={busy.has("new")} onCancel={() => setAdding(false)}
            onAdd={(title, template, onError) => void run("new", async () => {
              try {
                await createAndOpen({ kind: "custom", title, template });
                setAdding(false);
              } catch (error) {
                onError(reason(error));
              }
            })} />
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deleting)} onOpenChange={(open) => !open && !(deletingId && busy.has(deletingId)) && setDeletingId(null)}>
        <DialogContent onCloseAutoFocus={returnFocus}>
          {deleting ? (
            <>
              <DialogHeader>
                <DialogTitle className="[overflow-wrap:anywhere]">Delete “{deleting.title || "Untitled page"}”?</DialogTitle>
                <DialogDescription>
                  Everything on this page is removed and its address will stop working. This can’t be undone.
                  {deleting.status === "live" ? " To take it off your store but keep the content, use Hide instead." : null}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="ghost" disabled={busy.has(deleting.id)} onClick={() => setDeletingId(null)}>Cancel</Button>
                <Button type="button" className="bg-red-600 hover:bg-red-700" disabled={busy.has(deleting.id)}
                  onClick={() => change(deleting.id, async () => {
                    await remove.mutateAsync(deleting.id);
                    setDeletingId(null);
                    toast.success("Page deleted.");
                  })}>
                  {busy.has(deleting.id) ? <Loader2 className="animate-spin" /> : null}Delete page
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

function StatusBadge({ status }: { status: ReturnType<typeof pageStatus> }) {
  return <span data-status className={cn("rounded px-1.5 py-0.5 text-[11px] font-medium", TONES[status.tone])}>{status.label}</span>;
}

export function PageStatusBadge({ page }: { page: Pick<StorePageSummary, "status" | "hasUnpublishedChanges"> }) {
  return <StatusBadge status={pageStatus(page)} />;
}

function PageRow({ title, address, status, busy, children }: { title: string; address?: string; status: ReturnType<typeof pageStatus>; busy: boolean; children: ReactNode }) {
  return (
    <li aria-busy={busy} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
      <div className="min-w-0 flex-1 basis-44">
        <p data-title className="text-sm font-medium [overflow-wrap:anywhere]">{title}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
          <StatusBadge status={status} />
          {address ? <span className="min-w-0 text-muted [overflow-wrap:anywhere]">{address}</span> : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {busy ? <Loader2 role="img" className="size-4 animate-spin text-muted" aria-label="Working" /> : null}
        {children}
      </div>
    </li>
  );
}

function MenuItem({ icon, hint, className, children, ...props }: { icon: ReactNode; hint?: string; className?: string; disabled?: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <DropdownMenuItem {...props} className={cn("text-xs max-sm:min-h-11 [&_svg]:size-4", className)}>
      {icon}
      <span>{children}{hint ? <span className="block text-[11px] text-muted">{hint}</span> : null}</span>
    </DropdownMenuItem>
  );
}

export function Notice({ children, retry }: { children: ReactNode; retry?: ReturnType<typeof useRetry> }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">
      <p className="min-w-0">{children}</p>
      {retry ? <RetryButton size="xs" variant="secondary" retry={retry} /> : null}
    </div>
  );
}

/** Shown with a preview whose sections use store details that did not load. */
export function StoreFactsNotice({ facts, sections }: { facts: ReturnType<typeof useStoreFacts>; sections: LayoutSection[] }) {
  const retry = useRetry(facts.refetch);
  if (facts.data || !(facts.isError || retry.retrying) || !sectionsNeedFacts(sections)) return null;
  return <Notice retry={retry}>Your contact details and automatic answers could not be loaded, so they are missing from the preview.</Notice>;
}

function AddPageForm({ busy, onAdd, onCancel }: { busy: boolean; onAdd: (title: string, template: Template, onError: (message: string) => void) => void; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<Template>("blank");
  const [titleError, setTitleError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  function submit(event: FormEvent) {
    event.preventDefault();
    const name = title.trim();
    setRefusal(null);
    setTitleError(name ? null : "Give the page a title.");
    if (name) onAdd(name, template, setRefusal);
  }
  return (
    <form onSubmit={submit} className="grid min-w-0 gap-4">
      <TextField id="new-page-title" label="Page title" value={title} max={PAGE_TEXT_LIMITS.title} placeholder="Diwali sale" error={titleError} onChange={(value) => { setTitle(value); setTitleError(null); setRefusal(null); }} />
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-xs font-medium">Start from</legend>
        {TEMPLATES.map((item) => (
          <label key={item.value} className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-border px-3 py-2 has-[:checked]:border-brand">
            <input type="radio" name="new-page-template" value={item.value} checked={template === item.value} onChange={() => setTemplate(item.value)} className="mt-0.5 size-4 shrink-0 accent-brand" />
            <span className="min-w-0"><span className="block text-xs font-medium">{item.label}</span><span className="block text-xs text-muted">{item.hint}</span></span>
          </label>
        ))}
      </fieldset>
      {refusal ? <p role="alert" className="text-xs text-red-600 dark:text-red-400">{refusal}</p> : null}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : null}Add page</Button>
      </DialogFooter>
    </form>
  );
}
