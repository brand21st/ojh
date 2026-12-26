"use client";

import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { checkEdit, dropSaved, isUnsaved, rebaseRow, savedItem, toPayload, type Edits, type ItemChanges, type ItemEdit } from "@/components/ai-accountant/item-cost-edits";
import { onSessionEnd } from "@/lib/auth/leave-session";
import { api, ApiError } from "@/lib/hooks/use-api";
import type { SoldItem } from "@/modules/ai-accountant/items";
import type { MeResponse } from "@/types/api";

/*
 * Edits of the Products & costs page, kept in memory so that they outlive the page, as does a
 * running save. They are held per person and workspace and never stored in the browser.
 */

export const ITEMS_URL = "/api/v1/ai-accountant/items";
export const ITEMS_KEY = ["ai-accountant", "items"];
/** saveItemsSchema takes no more in one call. */
const SAVE_AT_ONCE = 500;

export type AppliesFrom = "today" | "start";
type ItemList = { organizationId: string; items: SoldItem[] };
type ItemCosts = { edits: Edits; saving: boolean; failure: string | null; /** The last answer, until a save succeeds. */ appliesFrom: AppliesFrom };

const EMPTY: ItemCosts = { edits: {}, saving: false, failure: null, appliesFrom: "today" };
const held = new Map<string, ItemCosts>();
const listeners = new Set<() => void>();

export function loadItems() {
  return api<ItemList>(ITEMS_URL);
}

/** Whose edits these are. */
export function ownerOf(me: MeResponse | undefined) {
  return me?.organization ? `${me.user.id}:${me.organization.id}` : null;
}

function organizationOf(owner: string) {
  return owner.slice(owner.indexOf(":") + 1);
}

export function unsavedRows(edits: Edits) {
  return Object.values(edits)
    .map((edit) => ({ edit, ...checkEdit(edit) }))
    .filter(isUnsaved);
}

function read(owner: string) {
  return held.get(owner) ?? EMPTY;
}

function warnBeforeClose(event: BeforeUnloadEvent) {
  event.preventDefault();
}

function changed() {
  const unsaved = [...held.values()].some((state) => unsavedRows(state.edits).length);
  if (unsaved) window.addEventListener("beforeunload", warnBeforeClose);
  else window.removeEventListener("beforeunload", warnBeforeClose);
  for (const listener of listeners) listener();
}

function update(owner: string, change: Partial<ItemCosts>) {
  held.set(owner, { ...read(owner), ...change });
  changed();
}

export function updateEdits(owner: string, change: (edits: Edits) => Edits) {
  const now = read(owner);
  const edits = change(now.edits);
  if (edits === now.edits) return;
  // Once nothing is left unsaved, an earlier failure no longer matters.
  update(owner, { edits, failure: now.failure && unsavedRows(edits).length ? now.failure : null });
}

/** Forgets everything. A save that is running stops after the part it is sending. */
export function clearItemCosts() {
  held.clear();
  if (typeof window !== "undefined") changed();
}
onSessionEnd(clearItemCosts);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useItemCosts(owner: string) {
  return useSyncExternalStore(subscribe, () => read(owner), () => EMPTY);
}

const UNSAVED_NOTICE = "item-costs-unsaved";

/** Back on the page, which shows what is unsaved itself. */
export function forgetUnsavedNotice() {
  toast.dismiss(UNSAVED_NOTICE);
}

/** Said once when the page is left. A running save says itself how it ended. */
export function tellUnsaved(owner: string) {
  const { edits, saving } = read(owner);
  if (saving) return;
  const count = unsavedRows(edits).length;
  if (count === 1) toast.warning("1 product is not saved yet. Come back to this page to save it.", { id: UNSAVED_NOTICE });
  else if (count) toast.warning(`${count} products are not saved yet. Come back to this page to save them.`, { id: UNSAVED_NOTICE });
}

/** Sends the rows in parts. Each part that is saved leaves the edits, so a retry sends only the rest. */
export async function saveItemCosts(client: QueryClient, owner: string, rows: Array<{ edit: ItemEdit; changes: ItemChanges }>, appliesFrom: AppliesFrom) {
  if (read(owner).saving || !rows.length) return;
  const keys = rows.map((row) => row.edit.item.itemKey);
  // Until the answer is in, a value put back to what was stored is a change too.
  updateEdits(owner, (edits) => ({ ...edits, ...Object.fromEntries(keys.map((key) => [key, { ...edits[key]!, unsure: true as const }])) }));
  update(owner, { saving: true, failure: null, appliesFrom });
  const cleared = () => !held.has(owner);
  const organizationId = organizationOf(owner);
  let otherWorkspace = false;
  let saved = 0;
  let failure: string | null = null;
  let done = rows.length;
  try {
    for (; saved < rows.length && !cleared(); saved += SAVE_AT_ONCE) {
      const part = rows.slice(saved, saved + SAVE_AT_ONCE);
      await api(ITEMS_URL, { method: "POST", body: JSON.stringify({ items: part.map((row) => toPayload(row.edit, row.changes)), appliesFrom, expectedOrganizationId: organizationId }) });
      if (cleared()) return;
      // A list that is still loading may be older than what was just saved.
      await client.cancelQueries({ queryKey: ITEMS_KEY });
      const changes = new Map(part.map((row) => [row.edit.item.itemKey, row.changes]));
      client.setQueryData<ItemList>(ITEMS_KEY, (now) => now && { ...now, items: now.items.map((item) => (changes.has(item.itemKey) ? savedItem(item, changes.get(item.itemKey)!) : item)) });
      updateEdits(owner, (edits) => part.reduce((next, row) => dropSaved(next, row.edit, savedItem(row.edit.item, row.changes)), edits));
    }
  } catch (error) {
    // Another tab changed the workspace. The server refused before it wrote anything.
    otherWorkspace = error instanceof ApiError && error.code === "CONFLICT";
    failure = error instanceof Error ? error.message : "Could not save your products. Please try again.";
  }
  if (cleared()) return;

  if (failure !== null) {
    const rest = keys.slice(saved);
    done = saved;
    if (otherWorkspace) {
      updateEdits(owner, (edits) => rest.reduce((next, key) => (next[key] ? rebaseRow(next, key, next[key].item) : next), edits));
      if (saved) failure = "You are signed in to a different workspace now.";
    } else {
      // The failed part may be stored after all, so compare with what is stored now. If that
      // cannot be read either, the rows stay unsaved as they are.
      const list = await loadItems().catch(() => null);
      if (cleared()) return;
      if (list?.organizationId === organizationId) {
        const stored = new Map(list.items.map((item) => [item.itemKey, item]));
        updateEdits(owner, (edits) => rest.reduce((next, key) => (stored.has(key) ? rebaseRow(next, key, stored.get(key)!) : next), edits));
        done += rows.slice(saved).filter(({ edit }) => {
          const item = stored.get(edit.item.itemKey);
          return item && !isUnsaved(checkEdit({ ...edit, item, unsure: undefined }));
        }).length;
      }
    }
    if (done === rows.length) failure = null;
    else if (done) failure = `Saved ${done} of ${rows.length} products. The rest are still here. ${failure}`;
  }

  // The page shows a failure only next to what is still unsaved.
  const left = unsavedRows(read(owner).edits).length;
  update(owner, { saving: false, failure: left ? failure : null, appliesFrom: failure === null ? "today" : appliesFrom });
  // Someone who left the page cannot see its count, so rows the message does not cover are named.
  const away = listeners.size === 0 && left > rows.length - done;
  const rest = away ? ` ${left === 1 ? "1 product is" : `${left} products are`} still not saved. Go back to Products & costs to save ${left === 1 ? "it" : "them"}.` : "";
  if (failure !== null) toast.error(failure + rest);
  else if (rest) toast.warning(`Saved. Your books are updating.${rest}`);
  else toast.success("Saved. Your books are updating.");
  // The list would now be that of the other workspace.
  if (!otherWorkspace) void client.invalidateQueries({ queryKey: ["ai-accountant"] });
}
