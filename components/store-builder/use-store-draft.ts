"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@/lib/hooks/use-api";
import type { StoreBuilderState, StoreDraft, StoreLayoutVersion } from "@/modules/storefront/builder";
import { normalizeStorefrontFooterConfig } from "@/modules/storefront/footer";
import { defaultSections, normalizeStoreLayout, type LayoutSection, type StoreLayout } from "@/modules/storefront/layout/schema";
import { RowHistory, type StoredRows, type Unfinished } from "@/modules/storefront/pages/unfinished-rows";
import { withServerCleaning } from "./server-cleaning";
import { AUTOSAVE_MS, useBuilderMutations, VERSIONS_KEY } from "./use-store-builder";
import { mayHaveWorked } from "./use-store-pages";

/** A draft on its way: `draft` is what was on screen, `stored` is what the server gets. */
type Sent = { draft: StoreDraft; stored: StoreDraft; rows: StoredRows };

type State = {
  /** What is on screen. */
  draft: StoreDraft;
  /** The draft on screen when it was last saved. */
  saved: StoreDraft;
  /** The last copy from the server that holds only changes known here. */
  server: StoreBuilderState;
  /** What could not be saved, so autosave waits for something new. */
  failed: StoreDraft | null;
  error: string | null;
  /** Sent without a clear answer. One of these may be what the server holds now. */
  unanswered: Sent[];
  /** Videos, reviews and badges on screen that are not stored as they are. */
  unfinished: Unfinished | null;
  conflict: boolean;
  busy: "saving" | "publishing" | "discarding" | "restoring" | "reloading" | null;
  /** Goes up when the whole draft is replaced, which ends forms and uploads that belong to the old one. */
  revision: number;
};

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

const open = (server: StoreBuilderState, revision = 0): State => ({
  draft: server.draft,
  saved: server.draft,
  server,
  failed: null,
  error: null,
  unanswered: [],
  unfinished: null,
  conflict: false,
  busy: null,
  revision,
});

/** There is something to send. After a save without an answer the server may hold anything, also when the edit was undone. */
const isDirty = (state: State) => !same(state.draft, state.saved) || state.unanswered.length > 0;
const canAutosave = (state: State) => isDirty(state) && !state.conflict && !(state.failed && same(state.failed, state.draft));
const tidy = ({ layout, footer, featuredProductIds }: StoreDraft) => [normalizeStoreLayout(layout), normalizeStorefrontFooterConfig(footer), featuredProductIds];
const holds = (server: StoreBuilderState, { stored }: Sent) => same(tidy(server.draft), tidy(stored));

const isDiscarded = (server: StoreBuilderState) => server.draftUpdatedAt === null && !server.hasUnpublishedChanges;
/** All that is known here of a version is its summary. A classic one has no theme or sections, and becomes the classic design. */
function isRestored({ draft: { layout } }: StoreBuilderState, version: StoreLayoutVersion) {
  return layout.themeId === (version.themeId ?? "classic")
    && layout.sections.length === (version.sectionCount || defaultSections().length)
    && (!version.accentColor || layout.tokens.accent.toLowerCase() === version.accentColor.toLowerCase());
}

const isStale = (error: unknown) => error instanceof ApiError && error.code === "CONFLICT";
const reason = (error: unknown) => (error instanceof ApiError ? error.message : "Check your connection and try again.");

type Refetch = () => Promise<{ isSuccess: boolean; data?: StoreBuilderState; error: unknown }>;
type Outcome = { ok: boolean; problem: string | null };

/**
 * The store design draft: what is on screen, and getting it to the server without losing it or overwriting someone else.
 * Saves the way use-page-draft.ts does. `incoming` is the copy that was read last.
 */
export function useStoreDraft(incoming: StoreBuilderState, { canWrite, refetch }: { canWrite: boolean; refetch: Refetch }) {
  const queryClient = useQueryClient();
  const mutations = useBuilderMutations();
  const [state, setState] = useState(() => open(incoming));
  const [history] = useState(() => {
    const rows = new RowHistory();
    rows.opened(incoming.draft.layout);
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
    const { draft } = latest.current;
    const { content, rows } = history.toStore(draft.layout);
    return { draft, stored: { ...draft, layout: content }, rows };
  }

  /** The server holds `sent`. Newer edits stay unsaved. */
  function accept(server: StoreBuilderState, sent: Sent) {
    const { draft } = latest.current;
    const onScreen = draft === sent.draft ? withServerCleaning(draft, server.draft) : draft;
    history.stored(sent.rows);
    history.edited(draft.layout, onScreen.layout);
    set({
      draft: onScreen,
      saved: draft === sent.draft ? onScreen : sent.draft,
      server,
      failed: null,
      error: null,
      unanswered: [],
      unfinished: history.unfinished(onScreen.layout),
      conflict: false,
    });
  }

  function replace(server: StoreBuilderState) {
    history.opened(server.draft.layout);
    set({ ...open(server, latest.current.revision + 1), busy: latest.current.busy });
  }

  /** Resolves with the reason when the server does not hold `sent`, else null. */
  async function write(sent: Sent, request: (expectedDraftUpdatedAt: string | null) => Promise<StoreBuilderState>): Promise<string | null> {
    try {
      accept(await request(latest.current.server.draftUpdatedAt), sent);
      return null;
    } catch (error) {
      const unclear = mayHaveWorked(error);
      if (unclear) set({ unanswered: [...latest.current.unanswered, sent] });
      if (unclear || (isStale(error) && latest.current.unanswered.length)) {
        const { isSuccess, data: server } = await refetch();
        if (!isSuccess || !server) return unclear ? reason(error) : "Could not check the saved copy. Try again.";
        if (server.draftUpdatedAt === latest.current.server.draftUpdatedAt) return reason(error);
        const mine = latest.current.unanswered.findLast((item) => holds(server, item));
        if (mine) {
          accept(server, mine);
          return null;
        }
        set({ conflict: true });
      } else if (isStale(error)) {
        set({ conflict: true });
      }
      return reason(error);
    }
  }

  async function saveOnce(): Promise<boolean> {
    const sent = outgoing();
    const problem = await write(sent, (expectedDraftUpdatedAt) => mutations.saveDraft.mutateAsync({ ...sent.stored, expectedDraftUpdatedAt }));
    if (problem === null) return true;
    const { conflict } = latest.current;
    // The refused edit was undone meanwhile, so the server holds what is on screen.
    if (!conflict && !isDirty(latest.current)) {
      set({ failed: null, error: null });
      return true;
    }
    set({ failed: sent.draft, error: conflict ? null : problem });
    return false;
  }

  /** Whether everything on screen that can be sent was saved. */
  async function saveAll(): Promise<boolean> {
    while (isDirty(latest.current)) if (latest.current.conflict || !(await saveOnce())) return false;
    return !latest.current.conflict;
  }

  /** Saves now, also what failed before. */
  const save = () => run("saving", saveAll);

  /** Resolves with why it could not publish, or null. A failed save is shown by the editor itself. */
  function publish(): Promise<Outcome> {
    return run("publishing", async () => {
      if (!(await saveAll())) return { ok: false, problem: null };
      const problem = await write(outgoing(), (expectedDraftUpdatedAt) => mutations.publish.mutateAsync(expectedDraftUpdatedAt));
      if (latest.current.conflict) return { ok: false, problem: null };
      if (problem === null && latest.current.server.hasUnpublishedChanges) return { ok: false, problem: "Could not publish. Try again." };
      return { ok: problem === null, problem };
    });
  }

  /** Puts another draft on the server and on screen. `happened` recognises it on the server when the answer got lost. */
  async function swap(request: () => Promise<StoreBuilderState>, happened: (server: StoreBuilderState) => boolean): Promise<Outcome> {
    try {
      replace(await request());
      return { ok: true, problem: null };
    } catch (error) {
      if (mayHaveWorked(error)) {
        const { isSuccess, data: server } = await refetch();
        if (isSuccess && server && happened(server)) {
          replace(server);
          return { ok: true, problem: null };
        }
        // Another copy than the one known here is shown, or is a conflict.
      }
      return { ok: false, problem: reason(error) };
    }
  }
  /** Goes back to the live copy. */
  const discard = () => run("discarding", () => swap(() => mutations.discard.mutateAsync(), isDiscarded));
  /** Takes a published version as the draft. */
  const restore = (versionId: string) => run("restoring", () => {
    const { draftUpdatedAt } = latest.current.server;
    const version = queryClient.getQueryData<StoreLayoutVersion[]>(VERSIONS_KEY)?.find(({ id }) => id === versionId);
    return swap(
      () => mutations.restore.mutateAsync(versionId),
      // A new stamp can also come from a save of this screen whose answer got lost.
      (server) => version !== undefined && server.draftUpdatedAt !== draftUpdatedAt && isRestored(server, version) && !latest.current.unanswered.some((item) => holds(server, item))
    );
  });

  /** Drops what is on screen for the server's copy. */
  function reload(): Promise<Outcome> {
    return run("reloading", async () => {
      const { isSuccess, data: server, error } = await refetch();
      if (!isSuccess || !server) return { ok: false, problem: reason(error) };
      replace(server);
      return { ok: true, problem: null };
    });
  }

  function edit(change: (draft: StoreDraft) => StoreDraft) {
    if (!canWrite) return;
    const before = latest.current.draft;
    const draft = change(before);
    history.edited(before.layout, draft.layout);
    set({ draft, unfinished: history.unfinished(draft.layout) });
    // Undoing what could not be saved leaves nothing to retry.
    if (!isDirty(latest.current)) set({ failed: null, error: null });
  }
  const setLayout = (patch: Partial<StoreLayout>) => edit((draft) => ({ ...draft, layout: { ...draft.layout, ...patch } }));

  /** `revision` is the draft the change was meant for: an upload can finish after a discard. */
  function changeSection(revision: number, sectionId: string, change: (current: LayoutSection["settings"]) => LayoutSection["settings"]) {
    if (revision !== latest.current.revision) return;
    edit((draft) => ({
      ...draft,
      layout: { ...draft.layout, sections: draft.layout.sections.map((section) => (section.id === sectionId ? ({ ...section, settings: change(section.settings) } as LayoutSection) : section)) },
    }));
  }

  /** The draft was read again, for example after someone else changed it. */
  const readAgain = useEffectEvent(() => {
    const { server, unanswered, unfinished } = latest.current;
    if (incoming === server) return;
    const mine = unanswered.findLast((item) => holds(incoming, item));
    if (same(incoming.draft, server.draft)) set({ server: incoming });
    else if (mine) accept(incoming, mine);
    else if (isDirty(latest.current) || unfinished) set({ conflict: true });
    else replace(incoming);
  });
  useEffect(() => {
    if (state.busy === null) readAgain();
  }, [incoming, state.busy]);

  const autosaves = canWrite && state.busy === null && canAutosave(state);
  const autosave = useEffectEvent(() => void run("saving", async () => canAutosave(latest.current) && (await saveOnce())));
  useEffect(() => {
    if (!autosaves) return;
    const timer = window.setTimeout(() => autosave(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [autosaves, state.draft, state.server, state.failed]);

  const dirty = isDirty(state);
  const unsaved = canWrite && (dirty || state.busy === "saving" || state.unfinished !== null);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const leave = useEffectEvent(() => {
    const { conflict, busy, unfinished } = latest.current;
    if (!canWrite || conflict || !(isDirty(latest.current) || busy === "saving" || unfinished)) return;
    void run("saving", saveAll).then(() => {
      const { unfinished } = latest.current;
      if (isDirty(latest.current)) toast.error("Your last changes to the store design could not be saved.");
      else if (unfinished) toast.warning(unfinished.left);
    });
  });
  useEffect(() => () => leave(), []);

  return {
    draft: state.draft,
    server: state.server,
    revision: state.revision,
    busy: state.busy,
    error: state.error,
    conflict: state.conflict,
    unfinished: state.unfinished?.notice ?? null,
    /** There is something to send. */
    dirty,
    edit,
    setLayout,
    changeSection,
    save,
    publish,
    discard,
    restore,
    reload,
  };
}
