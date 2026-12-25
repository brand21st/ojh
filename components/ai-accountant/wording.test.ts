import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const FOLDERS = ["components/ai-accountant", "app/(site)/dashboard/ai-accountant"];
const files = FOLDERS.flatMap((folder) =>
  readdirSync(path.join(process.cwd(), folder), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
    .map((name) => `${folder}/${name.replaceAll("\\", "/")}`)
);
/** Names that stay in the code and are never shown. */
const INTERNAL = /\/ledger\/sync|lastSyncedAt|useSyncExternalStore|^\s*sync: \{/gm;

describe("wording", () => {
  it.each(files)("%s does not say sync", (file) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8").replace(INTERNAL, "");
    expect(source.match(/.*sync(?!hronous).*/gi)?.filter((line) => !/\basync\b/.test(line)) ?? []).toEqual([]);
  });
});
