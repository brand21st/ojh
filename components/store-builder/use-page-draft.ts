"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@/lib/hooks/use-api";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { isAutomaticSlug, isPageSlug, normalizePageContent, slugFromTitle, withoutUnfinishedRows, type PageContent } from "@/modules/storefront/pages/content";
import type { StorePageState } from "@/modules/storefront/pages/service";
import { AUTOSAVE_MS } from "./use-store-builder";
import { isStalePageError, mayHaveWorked, stampOf, storePageKey, useStorePageMutations } from "./use-store-pages";

type PageDraft = { content: PageContent; slug: string };

type State = {
  /** What is on screen. The address can be empty or half-typed. */
  draft: PageDraft;
  /** The content on screen when it was last saved. */
  saved: PageContent;
  /** The last copy from the server that holds only changes known here. */
  server: StorePageState;
  /** The address is made from the title until the merchant writes one. */
  followsTitle: boolean;
  /** Another page has this address. */
  takenSlug: string | null;
  /** What could not be saved, so autosave waits for something new. */
  failed: PageDraft | null;
  error: string | null;
  conflict: boolean;
  busy: "saving" | "publishing" | "discarding" | "reloading" | null;
  /** Goes up when the whole draft is replaced, which ends forms and uploads that belong to the old one. */
  revision: number;
};

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function open(page: StorePageState, revision = 0): State {
  return {
    draft: { content: page.content, slug: page.slug },
    saved: page.content,
    server: page,
    followsTitle: page.kind === "custom" && isAutomaticSlug(page.slug, page.content.title),
    takenSlug: null,
    failed: null,
    error: null,
    conflict: false,
    busy: null,
    revision,
  };
}

/** What a save sends. An address that can't be used stays on screen and the stored one is kept. */
function toSave({ draft, server, takenSlug }: State): PageDraft {
  const usable = !server.slugLocked && isPageSlug(draft.slug) && draft.slug !== takenSlug;
  return { content: draft.content, slug: usable ? draft.slug : server.slug };
}

const isDirty = (state: State) => !same(state.draft.content, state.saved) || toSave(state).slug !== state.server.slug;
const canAutosave = (state: State) => isDirty(state) && !state.conflict && !(state.failed && same(state.failed, toSave(state)));
const isPublished = (page: StorePageState) => page.status === "live" && !page.hasUnpublishedChanges;
const holds = (page: StorePageState, { content, slug }: PageDraft) =>
  page.slug === slug && same(normalizePageContent(page.content), normalizePageContent(withoutUnfinishedRows(content)));

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Takes over what the server removed, like deleted products. Text and unfinished rows stay as they are on screen. */
function withServerCleaning<T>(mine: T, theirs: unknown): T {
  const merge = (a: unknown, b: unknown): unknown => {
    if (typeof a === "string" && typeof b === "string") return a;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.every((item) => typeof item === "string")) return b;
      return a.length === b.length ? a.map((item, index) => merge(item, b[index])) : a;
    }
    if (isObject(a) && isObject(b)) return Object.fromEntries(Object.entries(a).map(([key, value]) => [key, key in b ? merge(value, b[key]) : value]));
    return b;
  };
  const merged = merge(mine, theirs) as T;
  return same(merged, mine) ? mine : merged;
}

const reason = (error: unknown) => (error instanceof ApiError ? error.message : "Check your connection and try again.");

type Refetch = () => Promise<{ isSuccess: boolean; data?: StorePageState; error: unknown }>;

/**
 * The draft of one page: what is typed, and getting it to the server without losing it or overwriting someone else.
 * Mount it once per page id, with a fresh copy of the page.
 */
export function usePageDraft(initial: StorePageState, { canWrite, refetch }: { canWrite: boolean; refetch: Refetch }) {
  const { id } = initial;
  const queryClient = useQueryClient();
  const mutations = useStorePageMutations();
  const [state, setState] = useState(() => open(initial));
  /** The same state for work that finishes later. */
  const latest = useRef(state);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** Sent without a clear answer. One of these may be what the server holds now. */
  const unanswered = useRef<PageDraft[]>([]);

  function set(patch: Partial<State>) {
    latest.current = { ...latest.current, ...patch };
    setState(latest.current);
  }

  /** One request at a time, each with the state the one before it left. */
  function run<T>(busy: State["busy"], work: () => Promise<T>): Promise<T> {
    const next = queue.current.then(async () => {
      set({ busy });
      try {
        return await work();
      } finally {
        set({ busy: null });
      }
    });
    queue.current = next.catch(() => {});
    return next;
  }

  /** The server holds `sent`. Newer edits stay unsaved. */
  function accept(page: StorePageState, sent: PageDraft) {
    const { draft } = latest.current;
    const content = draft.content === sent.content ? withServerCleaning(draft.content, page.content) : draft.content;
    unanswered.current = [];
    set({
      draft: { content, slug: page.slugLocked ? page.slug : draft.slug },
      saved: draft.content === sent.content ? content : sent.content,
      server: page,
      failed: null,
      error: null,
      conflict: false,
    });
  }

  function replace(page: StorePageState) {
    unanswered.current = [];
    set({ ...open(page, latest.current.revision + 1), busy: latest.current.busy });
  }

  /** The page can have been read again since the last answer. Its newer stamp is only safe with content known here. */
  function currentStamp() {
    const { server } = latest.current;
    const cached = queryClient.getQueryData<StorePageState>(storePageKey(id));
    if (cached && stampOf(cached) > stampOf(server) && cached.slug === server.slug && same(cached.content, server.content)) set({ server: cached });
    return latest.current.server.draftUpdatedAt;
  }

  /** Resolves with the reason when the server does not hold `sent`, else null. */
  async function write(sent: PageDraft, request: (expectedDraftUpdatedAt: string | null) => Promise<StorePageState>): Promise<string | null> {
    try {
      accept(await request(currentStamp()), sent);
      return null;
    } catch (error) {
      const unclear = mayHaveWorked(error);
      if (unclear) unanswered.current.push(sent);
      if (unclear || (isStalePageError(error) && unanswered.current.length)) {
        const { isSuccess, data: page } = await refetch();
        if (!isSuccess || !page) return unclear ? reason(error) : "Could not check the saved copy. Try again.";
        if (stampOf(page) <= stampOf(latest.current.server)) return reason(error);
        const mine = unanswered.current.findLast((item) => holds(page, item));
        if (mine) {
          accept(page, mine);
          return null;
        }
        set({ conflict: true });
      } else if (isStalePageError(error)) {
        set({ conflict: true });
      } else if (error instanceof ApiError && error.code === "CONFLICT") {
        set({ takenSlug: sent.slug });
      }
      return reason(error);
    }
  }

  async function saveOnce(): Promise<boolean> {
    const sent = toSave(latest.current);
    const stored = { content: withoutUnfinishedRows(sent.content), slug: sent.slug };
    const problem = await write(sent, (expectedDraftUpdatedAt) => mutations.saveDraft.mutateAsync({ id, ...stored, expectedDraftUpdatedAt }));
    if (problem === null) return true;
    // A conflict and a taken address are shown in their own place.
    const { conflict, takenSlug } = latest.current;
    set({ failed: sent, error: conflict || takenSlug === sent.slug ? null : problem });
    return false;
  }

  async function saveAll(): Promise<boolean> {
    while (isDirty(latest.current)) {
      if (latest.current.conflict || !(await saveOnce())) return false;
    }
    return true;
  }

  /** Saves now, also what failed before. */
  function save(): Promise<boolean> {
    return run("saving", () => {
      set({ takenSlug: null });
      return saveAll();
    });
  }

  /** Resolves with why it could not publish, or null. A failed save is shown by the editor itself. */
  function publish(): Promise<{ ok: boolean; problem: string | null }> {
    return run("publishing", async () => {
      if (!(await saveAll())) return { ok: false, problem: null };
      const problem = await write(toSave(latest.current), (expectedDraftUpdatedAt) => mutations.publish.mutateAsync({ id, expectedDraftUpdatedAt }));
      if (latest.current.conflict) return { ok: false, problem: null };
      if (problem === null && !isPublished(latest.current.server)) return { ok: false, problem: "Could not publish the page. Try again." };
      return { ok: problem === null, problem };
    });
  }

  /** Goes back to the live copy. */
  function discard(): Promise<{ ok: boolean; problem: string | null }> {
    return run("discarding", async () => {
      try {
        replace(await mutations.discard.mutateAsync({ id, expectedDraftUpdatedAt: currentStamp() }));
        return { ok: true, problem: null };
      } catch (error) {
        if (mayHaveWorked(error)) {
          const { isSuccess, data: page } = await refetch();
          if (isSuccess && page && stampOf(page) > stampOf(latest.current.server)) {
            if (isPublished(page)) {
              replace(page);
              return { ok: true, problem: null };
            }
            set({ conflict: true });
          }
        } else if (isStalePageError(error)) {
          set({ conflict: true });
        }
        return { ok: false, problem: latest.current.conflict ? null : reason(error) };
      }
    });
  }

  /** Drops what is on screen for the server's copy. Resolves with why it could not, or null. */
  function reload(): Promise<string | null> {
    return run("reloading", async () => {
      const { isSuccess, data: page, error } = await refetch();
      if (!isSuccess || !page) return reason(error);
      replace(page);
      return null;
    });
  }

  function edit(change: (draft: PageDraft) => PageDraft, more: Partial<State> = {}) {
    if (canWrite) set({ draft: change(latest.current.draft), ...more });
  }
  const setContent = (patch: Partial<PageContent>) => edit((draft) => ({ ...draft, content: { ...draft.content, ...patch } }));

  /** `revision` is the draft the change was meant for: an upload can finish after a discard. */
  function changeSection(revision: number, sectionId: string, change: (current: LayoutSection["settings"]) => LayoutSection["settings"]) {
    if (revision !== latest.current.revision) return;
    edit((draft) => ({
      ...draft,
      content: { ...draft.content, sections: draft.content.sections.map((section) => (section.id === sectionId ? { ...section, settings: change(section.settings) } : section)) },
    }));
  }

  /** Keeps the stored address when it already fits, so its number doesn't get lost. */
  function slugFor(title: string): string {
    const { draft, server } = latest.current;
    if (!title.trim()) return draft.slug;
    return isAutomaticSlug(server.slug, title) ? server.slug : slugFromTitle(title);
  }
  function setTitle(title: string) {
    const { followsTitle, server } = latest.current;
    edit((draft) => ({ content: { ...draft.content, title }, slug: followsTitle && !server.slugLocked ? slugFor(title) : draft.slug }));
  }
  function setSlug(text: string) {
    if (!latest.current.server.slugLocked) edit((draft) => ({ ...draft, slug: text.toLowerCase().replace(/\s+/g, "-") }), { followsTitle: false });
  }
  /** Leaving the field tidies a half-typed address, or puts one back when it is empty. */
  function settleSlug() {
    const { draft, server } = latest.current;
    if (server.slugLocked || isPageSlug(draft.slug)) return;
    if (/[a-z0-9]/i.test(draft.slug.normalize("NFKD"))) return edit((current) => ({ ...current, slug: slugFromTitle(current.slug) }));
    const custom = server.kind === "custom";
    edit((current) => ({ ...current, slug: custom && current.content.title.trim() ? slugFor(current.content.title) : server.slug }), { followsTitle: custom });
  }

  const autosaves = canWrite && canAutosave(state);
  const autosave = useEffectEvent(() => void run("saving", async () => canAutosave(latest.current) && saveOnce()));
  useEffect(() => {
    if (!autosaves) return;
    const timer = window.setTimeout(() => autosave(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [autosaves, state.draft, state.server, state.failed]);

  const unsaved = canWrite && (isDirty(state) || state.draft.slug !== state.server.slug);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const leave = useEffectEvent(() => {
    if (!canWrite || !isDirty(latest.current) || latest.current.conflict) return;
    const title = latest.current.draft.content.title.trim() || "Untitled page";
    void run("saving", saveAll).then((ok) => {
      if (!ok) toast.error(`Your last changes to “${title}” could not be saved.`);
    });
  });
  useEffect(() => () => leave(), []);

  return {
    content: state.draft.content,
    slug: state.draft.slug,
    slugTaken: state.draft.slug === state.takenSlug,
    server: state.server,
    revision: state.revision,
    busy: state.busy,
    error: state.error,
    conflict: state.conflict,
    dirty: isDirty(state),
    unsaved,
    setContent,
    setTitle,
    setSlug,
    settleSlug,
    changeSection,
    save,
    publish,
    discard,
    reload,
  };
}
