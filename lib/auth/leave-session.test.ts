/**
 * @vitest-environment happy-dom
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const signOut = vi.fn();
const createClient = vi.fn(() => ({ auth: { signOut } }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => createClient() }));

import { enterSignedIn, onSessionEnd, signOutTo } from "./leave-session";

beforeEach(() => {
  calls.length = 0;
  signOut.mockReset().mockImplementation(async () => {
    calls.push("signOut");
    return { error: null };
  });
  createClient.mockReset().mockImplementation(() => ({ auth: { signOut } }));
  vi.spyOn(window.location, "assign").mockImplementation((url) => void calls.push(`load ${url}`));
  vi.spyOn(window.location, "replace").mockImplementation((url) => void calls.push(`replace ${url}`));
  vi.spyOn(window.location, "reload").mockImplementation(() => void calls.push("reload"));
});
afterEach(() => vi.restoreAllMocks());

describe("signOutTo", () => {
  it("signs out, then loads the next page in full", async () => {
    await signOutTo("/login");
    expect(calls).toEqual(["signOut", "load /login"]);
  });

  it("signs out this browser only, so the seller's phone stays signed in", async () => {
    await signOutTo("/login");
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });

  it.each([
    ["the request rejects", () => signOut.mockRejectedValue(new Error("offline"))],
    ["Supabase returns an error", () => signOut.mockResolvedValue({ error: { message: "500" } })],
    ["the client cannot be created", () => createClient.mockImplementation(() => { throw new Error("not configured"); })],
  ])("still loads the next page in full when %s", async (_name, fail) => {
    fail();
    await signOutTo("/partner/login");
    expect(calls.at(-1)).toBe("load /partner/login");
  });

  it("takes unsaved campaign text out of this tab, and nothing else", async () => {
    window.sessionStorage.setItem("postbus-unsaved-campaign:o:new", "{}");
    window.sessionStorage.setItem("other", "1");
    await signOutTo("/login");
    expect(Object.keys(window.sessionStorage)).toEqual(["other"]);
    window.sessionStorage.clear();
  });

  it("reloads if the browser's Back button revives the signed-out page from memory", async () => {
    await signOutTo("/login");
    const revive = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    revive(false);
    expect(calls).not.toContain("reload");
    revive(true);
    expect(calls).toContain("reload");
  });
});

it("every sign-out in the app goes through signOutTo, which clears cached data", () => {
  const root = path.resolve(__dirname, "../..");
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        if (readFileSync(path.join(root, rel), "utf8").includes("auth.signOut(")) callers.push(rel.split(path.sep).join("/"));
      }
    }
  };
  ["app", "components", "lib"].forEach(walk);
  expect(callers).toEqual(["lib/auth/leave-session.ts"]);
});

it("data kept outside the query cache is cleared before the page is left", async () => {
  let clear = true;
  onSessionEnd(() => { if (clear) calls.push("clear"); });
  await signOutTo("/login");
  enterSignedIn("/dashboard");
  clear = false;
  expect(calls).toEqual(["signOut", "clear", "load /login", "clear", "replace /dashboard"]);
});

it("a clear that fails stops neither the others nor leaving", async () => {
  let active = true;
  onSessionEnd(() => { if (active) throw new Error("broken"); });
  onSessionEnd(() => { if (active) calls.push("clear"); });
  await signOutTo("/login");
  enterSignedIn("/dashboard");
  active = false;
  expect(calls).toEqual(["signOut", "clear", "load /login", "clear", "replace /dashboard"]);
});

describe("enterSignedIn", () => {
  it("loads the app in full so nothing from an earlier account survives", () => {
    enterSignedIn("/dashboard/orders?page=2");
    expect(calls).toEqual(["replace /dashboard/orders?page=2"]);
  });
});
