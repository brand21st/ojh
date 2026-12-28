import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { indiaPostLoginProblem } from "@/lib/dashboard/india-post-login-problem";
import { createIndiaPostLoginError } from "@/modules/india-post/login-auth";
import { recordIndiaPostLoginFailure } from "@/modules/india-post/login-failure";
import { indiaPostSessionPersistPatch } from "@/modules/india-post/session-tokens";

const REFUSED = "India Post authentication failed. India Post said: Invalid user credentials";
const connection = { id: "conn-1", organization_id: "org-1", last_refreshed_at: "2026-12-27T10:00:00+00:00", last_error: null };

function db(result: { error: { message: string } | null } = { error: null }) {
  const writes: Array<{ patch: unknown; filters: unknown[][] }> = [];
  const client = {
    from: () => ({
      update(patch: unknown) {
        const write = { patch, filters: [] as unknown[][] };
        writes.push(write);
        const chain = {
          eq: (...args: unknown[]) => (write.filters.push(["eq", ...args]), chain),
          neq: (...args: unknown[]) => (write.filters.push(["neq", ...args]), chain),
          is: (...args: unknown[]) => (write.filters.push(["is", ...args]), chain),
          then: (resolve: (value: unknown) => void) => resolve(result),
        };
        return chain;
      },
    }),
  };
  return { client: client as unknown as SupabaseClient, writes };
}

describe("recordIndiaPostLoginFailure", () => {
  it("saves a refused login without touching the status, and only if no newer login succeeded", async () => {
    const { client, writes } = db();
    await recordIndiaPostLoginFailure(client, connection, createIndiaPostLoginError(400, REFUSED));
    expect(writes).toHaveLength(1);
    expect(writes[0].patch).toEqual({ last_error: REFUSED });
    expect(writes[0].filters).toEqual(
      expect.arrayContaining([
        ["eq", "id", "conn-1"],
        ["eq", "organization_id", "org-1"],
        ["neq", "status", "NOT_CONNECTED"],
        ["eq", "last_refreshed_at", connection.last_refreshed_at],
      ])
    );
  });

  it.each([
    ["an outage", createIndiaPostLoginError(503, "India Post authentication failed.")],
    ["a rate limit", createIndiaPostLoginError(429, "India Post authentication failed.")],
    ["a network failure", new TypeError("fetch failed")],
    ["a tracking 403", Object.assign(new Error("Forbidden"), { status: 403, code: "HTTP_403" })],
  ])("does not save %s", async (_name, error) => {
    const { client, writes } = db();
    await recordIndiaPostLoginFailure(client, connection, error);
    expect(writes).toHaveLength(0);
  });

  it("does not write the same refusal again", async () => {
    const { client, writes } = db();
    await recordIndiaPostLoginFailure(client, { ...connection, last_error: REFUSED }, createIndiaPostLoginError(400, REFUSED));
    expect(writes).toHaveLength(0);
  });

  it("does not throw when the save fails", async () => {
    const { client } = db({ error: { message: "db down" } });
    await expect(
      recordIndiaPostLoginFailure(client, connection, createIndiaPostLoginError(400, REFUSED))
    ).resolves.toBeUndefined();
  });
});

describe("a later successful login", () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY ??= "0".repeat(64);
  });
  it("clears the saved refusal", () => {
    expect(indiaPostSessionPersistPatch({ access_token: "a", expires_in: 900 })).toMatchObject({ last_error: null });
  });
});

describe("indiaPostLoginProblem", () => {
  it.each([
    [null, null],
    ["", null],
    [REFUSED, "refused"],
    ["India Post authentication failed.", "refused"],
    ["India Post authentication failed. India Post said: Realm not enabled", "refused"],
    ["fetch failed", "unreachable"],
  ])("%s -> %s", (message, expected) => expect(indiaPostLoginProblem(message)).toBe(expected));
});
