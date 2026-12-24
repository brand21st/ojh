"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@/lib/hooks/use-api";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { isAutomaticSlug, isPageSlug, normalizePageContent, slugFromTitle, type PageContent } from "@/modules/storefront/pages/content";
import type { StorePageState } from "@/modules/storefront/pages/service";
import { hasUnfinishedRow, RowHistory, type StoredRows, type Unfinished } from "@/modules/storefront/pages/unfinished-rows";
import { AUTOSAVE_MS } from "./use-store-builder";
import { isMissingPageError as isMissing, isStalePageError, mayHaveWorked, stampOf, storePageKey, useStorePageMutations } from "./use-store-pages";

type PageDraft = { content: PageContent; slug: string };
/** A draft on its way: `content` is what was on screen, `stored` is what the server gets. */
type Sent = PageDraft & { stored: PageContent; rows: StoredRows };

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
  /** A save is on its way, so the server is about to hold what it sent, also when that edit was undone meanwhile. */
  sending: boolean;
  /** Sent without a clear answer. One of these may be what the server holds now. */
  unanswered: Sent[];
  /** Videos, reviews and badges on screen that are not stored as they are. */
  unfinished: Unfinished | null;
  conflict: boolean;
  deleted: boolean;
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
    sending: false,
    unanswered: [],
    unfinished: null,
    conflict: false,
    deleted: false,
    busy: null,
    revision,
  };
}

/** What a save sends. An address that can't be used stays on screen and the stored one is kept. */
function toSave({ draft, server, takenSlug }: State): PageDraft {
  const usable = !server.slugLocked && isPageSlug(draft.slug) && draft.slug !== takenSlug;
  return { content: draft.content, slug: usable ? draft.slug : server.slug };
}

/** There is something to send. After a save without an answer the server may hold anything, also when the edit was undone. */
const isDirty = (state: State) => !same(state.draft.content, state.saved) || toSave(state).slug !== state.server.slug || state.unanswered.length > 0;
/** Closing now would lose something that is on screen. */
const isUnsaved = (state: State) => isDirty(state) || state.sending || state.draft.slug !== state.server.slug || state.unfinished !== null;
const isStuck = (state: State) => state.conflict || state.deleted;
const canAutosave = (state: State) => isDirty(state) && !isStuck(state) && !(state.failed && same(state.failed, toSave(state)));
const isPublished = (page: StorePageState) => page.status === "live" && !page.hasUnpublishedChanges;
const holds = (page: StorePageState, { stored, slug }: Sent) => page.slug === slug && same(normalizePageContent(page.content), normalizePageContent(stored));

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Takes over what the server removed, like deleted products. Text, and lists with an unfinished row, stay as they are on screen. */
function withServerCleaning(mine: PageContent, theirs: PageContent): PageContent {
  const merge = (a: unknown, b: unknown): unknown => {
    if (typeof a === "string" && typeof b === "string") return a;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.every((item) => typeof item === "string")) return b;
      return a.length === b.length ? a.map((item, index) => merge(item, b[index])) : a;
    }
    if (mine.sections.some((section) => section === a && hasUnfinishedRow(section))) return a;
    if (isObject(a) && isObject(b)) return Object.fromEntries(Object.entries(a).map(([key, value]) => [key, key in b ? merge(value, b[key]) : value]));
    return b;
  };
  const merged = merge(mine, theirs) as PageContent;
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
  const [history] = useState(() => {
    const rows = new RowHistory();
    rows.opened(initial.content);
    return rows;
  });
  /** The same state for work that finishes later. */
  const latest = useRef(state);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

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

  function outgoing(): Sent {
    const draft = toSave(latest.current);
    const { content, rows } = history.toStore(draft.content);
    return { ...draft, stored: content, rows };
  }

  /** The server holds `sent`. Newer edits stay unsaved. */
  function accept(page: StorePageState, sent: Sent) {
    const { draft } = latest.current;
    const content = draft.content === sent.content ? withServerCleaning(draft.content, page.content) : draft.content;
    history.stored(sent.rows);
    history.edited(draft.content, content);
    set({
      draft: { content, slug: page.slugLocked ? page.slug : draft.slug },
      saved: draft.content === sent.content ? content : sent.content,
      server: page,
      failed: null,
      error: null,
      unanswered: [],
      unfinished: history.unfinished(content),
      conflict: false,
    });
  }

  function replace(page: StorePageState) {
    history.opened(page.content);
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
  async function write(sent: Sent, request: (expectedDraftUpdatedAt: string | null) => Promise<StorePageState>): Promise<string | null> {
    try {
      accept(await request(currentStamp()), sent);
      return null;
    } catch (error) {
      const unclear = mayHaveWorked(error);
      if (unclear) set({ unanswered: [...latest.current.unanswered, sent] });
      if (isMissing(error)) {
        set({ deleted: true });
      } else if (unclear || (isStalePageError(error) && latest.current.unanswered.length)) {
        const { isSuccess, data: page, error: readError } = await refetch();
        if (isMissing(readError)) set({ deleted: true });
        if (!isSuccess || !page) return unclear ? reason(error) : "Could not check the saved copy. Try again.";
        if (stampOf(page) <= stampOf(latest.current.server)) return reason(error);
        const mine = latest.current.unanswered.findLast((item) => holds(page, item));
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

  async function saveOnce(): Promise<"saved" | "taken" | "failed"> {
    const sent = outgoing();
    set({ sending: true });
    const problem = await write(sent, (expectedDraftUpdatedAt) => mutations.saveDraft.mutateAsync({ id, content: sent.stored, slug: sent.slug, expectedDraftUpdatedAt }))
      .finally(() => set({ sending: false }));
    if (problem === null) return "saved";
    // A conflict, a deleted page and a taken address are shown in their own place.
    const taken = latest.current.takenSlug === sent.slug;
    const stuck = isStuck(latest.current);
    if (!taken && !stuck && !isDirty(latest.current)) {
      // The refused edit was undone meanwhile, so the server holds what is on screen.
      set({ failed: null, error: null });
      return "saved";
    }
    set({ failed: { content: sent.content, slug: sent.slug }, error: stuck || taken ? null : problem });
    return taken ? "taken" : "failed";
  }

  /** Whether everything that can be sent was saved. A taken address refuses the whole save, so the rest goes again with the stored one. */
  async function saveAll(): Promise<boolean> {
    let taken = false;
    while (isDirty(latest.current)) {
      if (isStuck(latest.current)) return false;
      const result = await saveOnce();
      if (result === "failed" || (result === "taken" && taken)) return false;
      if (result === "taken") taken = true;
    }
    set({ failed: null, error: null });
    return !taken;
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
      // Publishing fixes the stored address, so the one on screen has to be that one.
      if (!(await saveAll()) || latest.current.draft.slug !== latest.current.server.slug) return { ok: false, problem: null };
      const problem = await write(outgoing(), (expectedDraftUpdatedAt) => mutations.publish.mutateAsync({ id, expectedDraftUpdatedAt }));
      if (isStuck(latest.current)) return { ok: false, problem: null };
      if (problem === null && !isPublished(latest.current.server)) return { ok: false, problem: "Could not publish the page. Try again." };
      return { ok: problem === null, problem };
    });
  }

  /** Goes back to the live copy. */
  function discard(): Promise<{ ok: boolean; problem: string | null }> {
    return run("discarding", async () => {
      const request = async () => replace(await mutations.discard.mutateAsync({ id, expectedDraftUpdatedAt: currentStamp() }));
      try {
        await request().catch(async (error) => {
          if (!isStalePageError(error) || !latest.current.unanswered.length) throw error;
          // The newer copy can be the merchant's own save, whose answer was lost.
          const { isSuccess, data: page, error: readError } = await refetch();
          if (!isSuccess || !page) throw readError;
          const mine = latest.current.unanswered.findLast((item) => holds(page, item));
          if (!mine) throw error;
          accept(page, mine);
          await request();
        });
        return { ok: true, problem: null };
      } catch (error) {
        if (isMissing(error)) {
          set({ deleted: true });
        } else if (mayHaveWorked(error)) {
          const { isSuccess, data: page } = await refetch();
          if (isSuccess && page && stampOf(page) > stampOf(latest.current.server)) {
            if (isPublished(page)) {
              replace(page);
              return { ok: true, problem: null };
            }
            const mine = latest.current.unanswered.findLast((item) => holds(page, item));
            if (mine) accept(page, mine);
            else set({ conflict: true });
          }
        } else if (isStalePageError(error)) {
          set({ conflict: true });
        }
        return { ok: false, problem: isStuck(latest.current) ? null : reason(error) };
      }
    });
  }

  /** Drops what is on screen for the server's copy. */
  function reload(): Promise<{ ok: boolean; problem: string | null }> {
    return run("reloading", async () => {
      const { isSuccess, data: page, error } = await refetch();
      if (isMissing(error)) {
        set({ deleted: true });
        return { ok: false, problem: null };
      }
      if (!isSuccess || !page) return { ok: false, problem: reason(error) };
      replace(page);
      return { ok: true, problem: null };
    });
  }

  function edit(change: (draft: PageDraft) => PageDraft, more: Partial<State> = {}) {
    if (!canWrite) return;
    const before = latest.current.draft.content;
    const draft = change(latest.current.draft);
    history.edited(before, draft.content);
    set({ draft, unfinished: draft.content === before ? latest.current.unfinished : history.unfinished(draft.content), ...more });
    // Undoing what could not be saved leaves nothing to retry.
    if (!isDirty(latest.current)) set({ failed: null, error: null });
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
  const autosave = useEffectEvent(() => void run("saving", async () => canAutosave(latest.current) && (await saveOnce())));
  useEffect(() => {
    if (!autosaves) return;
    const timer = window.setTimeout(() => autosave(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [autosaves, state.draft, state.server, state.failed]);

  const unsaved = canWrite && isUnsaved(state);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const leave = useEffectEvent(() => {
    if (!canWrite || !isUnsaved(latest.current) || isStuck(latest.current)) return;
    void run("saving", saveAll).then(() => {
      const { draft, server, unfinished } = latest.current;
      const title = draft.content.title.trim() || "Untitled page";
      if (isDirty(latest.current)) return toast.error(`Your last changes to “${title}” could not be saved.`);
      const left = unfinished?.left ?? "";
      if (draft.slug !== server.slug) toast.warning(`“${title}”: the address “${draft.slug}” wasn’t saved. ${left || "Everything else was."}`);
      else if (left) toast.warning(`“${title}”: ${left}`);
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
    deleted: state.deleted,
    unfinished: state.unfinished?.notice ?? null,
    /** There is something to send. `unsaved` also covers what can't be sent, like a half-typed address. */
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
