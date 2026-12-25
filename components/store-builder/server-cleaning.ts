import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { hasUnfinishedRow } from "@/modules/storefront/pages/unfinished-rows";
import { continueRow } from "./row-identity";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isSection = (value: object): value is LayoutSection => "type" in value && "settings" in value;
const sameList = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((item, index) => item === b[index]);

function merge(mine: unknown, theirs: unknown, key = ""): unknown {
  if (typeof mine === "string" && typeof theirs === "string") return mine;
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    if (key.endsWith("Ids")) return sameList(mine, theirs) ? mine : theirs;
    if (mine.length !== theirs.length) return mine;
    const merged = mine.map((item, index) => merge(item, theirs[index]));
    return sameList(mine, merged) ? mine : merged;
  }
  if (isObject(mine) && isObject(theirs)) {
    if (isSection(mine) && hasUnfinishedRow(mine)) return mine;
    const merged = Object.fromEntries(Object.entries(mine).map(([name, value]) => [name, name in theirs ? merge(value, theirs[name], name) : value]));
    return sameList(Object.values(mine), Object.values(merged)) ? mine : continueRow(mine, merged);
  }
  return theirs;
}

/**
 * What stays on screen after a save: takes over what the server removed, like deleted products. Text, lists of words,
 * and lists the server left a row out of stay as they are typed. Everything unchanged keeps its object.
 */
export const withServerCleaning = <T>(mine: T, theirs: T): T => merge(mine, theirs) as T;
