"use client";

import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { checkEdit, dropSaved, isUnsaved, rebaseRow, savedItem, toPayload, type Edits, type ItemChanges, type ItemEdit } from "@/components/ai-accountant/item-cost-edits";
import { onSessionEnd } from "@/lib/auth/leave-session";
import { api } from "@/lib/hooks/use-api";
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
type ItemList = { items: SoldItem[] };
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

/** Said once when the page is left. */
export function tellUnsaved(owner: string) {
  const count = unsavedRows(read(owner).edits).length;
  if (count === 1) toast.warning("1 product is not saved yet. It is kept until you close this tab.");
  else if (count) toast.warning(`${count} products are not saved yet. They are kept until you close this tab.`);
}

/** Sends the rows in parts. Each part that is saved leaves the edits, so a retry sends only the rest. */
export async function saveItemCosts(client: QueryClient, owner: string, rows: Array<{ edit: ItemEdit; changes: ItemChanges }>, appliesFrom: AppliesFrom) {
  if (read(owner).saving || !rows.length) return;
  const keys = rows.map((row) => row.edit.item.itemKey);
  // Until the answer is in, a value put back to what was stored is a change too.
  updateEdits(owner, (edits) => ({ ...edits, ...Object.fromEntries(keys.map((key) => [key, { ...edits[key]!, unsure: true as const }])) }));
  update(owner, { saving: true, failure: null, appliesFrom });
  const cleared = () => !held.has(owner);
  let sent = false;
  let saved = 0;
  let failure: string | null = null;
  try {
    // Another tab may have signed in to a different account; the server would save these there.
    if (ownerOf(await api<MeResponse>("/api/v1/me")) !== owner) throw new Error("This browser is now signed in to a different account or workspace. Nothing was saved.");
    for (; saved < rows.length && !cleared(); saved += SAVE_AT_ONCE) {
      const part = rows.slice(saved, saved + SAVE_AT_ONCE);
      sent = true;
      await api(ITEMS_URL, { method: "POST", body: JSON.stringify({ items: part.map((row) => toPayload(row.edit, row.changes)), appliesFrom }) });
      if (cleared()) return;
      // A list that is still loading may be older than what was just saved.
      await client.cancelQueries({ queryKey: ITEMS_KEY });
      const changes = new Map(part.map((row) => [row.edit.item.itemKey, row.changes]));
      client.setQueryData<ItemList>(ITEMS_KEY, (now) => now && { ...now, items: now.items.map((item) => (changes.has(item.itemKey) ? savedItem(item, changes.get(item.itemKey)!) : item)) });
      updateEdits(owner, (edits) => part.reduce((next, row) => dropSaved(next, row.edit, savedItem(row.edit.item, row.changes)), edits));
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : "Could not save your products. Please try again.";
  }
  if (cleared()) return;

  if (failure !== null) {
    const rest = keys.slice(saved);
    if (sent) {
      // The failed part may be stored after all, so compare with what is stored now. If that
      // cannot be read either, the rows stay unsaved as they are.
      const list = await loadItems().catch(() => null);
      if (cleared()) return;
      if (list) {
        const stored = new Map(list.items.map((item) => [item.itemKey, item]));
        updateEdits(owner, (edits) => rest.reduce((next, key) => (stored.has(key) ? rebaseRow(next, key, stored.get(key)!) : next), edits));
      }
    } else {
      updateEdits(owner, (edits) => rest.reduce((next, key) => (next[key] ? rebaseRow(next, key, next[key].item) : next), edits));
    }
    const unsaved = new Set(unsavedRows(read(owner).edits).map((row) => row.edit.item.itemKey));
    const left = rest.filter((key) => unsaved.has(key)).length;
    if (!left) failure = null;
    else if (left < rows.length) failure = `Saved ${rows.length - left} of ${rows.length} products. The rest are still here. ${failure}`;
  }

  update(owner, { saving: false, failure, appliesFrom: failure === null ? "today" : appliesFrom });
  if (failure === null) toast.success("Saved. Your books are updating.");
  else toast.error(failure);
  void client.invalidateQueries({ queryKey: ["ai-accountant"] });
}
