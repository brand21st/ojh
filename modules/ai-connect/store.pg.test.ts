import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_CLIENTS } from "@/modules/ai-connect/clients";
import {
  AiGrantError,
  authenticateAccessToken,
  exchangeCode,
  refreshTokens,
  revokeConnection,
  startConnection,
} from "@/modules/ai-connect/store";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const USER = "40000000-0000-4000-8000-0000000000aa";
const [CHATGPT, CLAUDE] = AI_CLIENTS;
const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");
let db: PGlite;
let supabase: SupabaseClient;

const start = () =>
  startConnection(supabase, { organizationId: ORG, userId: USER, client: CHATGPT, codeChallenge: challenge });
const exchange = (code: string, override: Partial<Parameters<typeof exchangeCode>[1]> = {}) =>
  exchangeCode(supabase, { code, client: CHATGPT, redirectUri: CHATGPT.redirectUri, codeVerifier: verifier, ...override });
const refresh = (refreshToken: string, client = CHATGPT) => refreshTokens(supabase, { refreshToken, client });
/** Any chain of calls that ends in the given answer. */
function brokenQuery(answer: unknown): unknown {
  return new Proxy({}, { get: (_target, name) => (name === "then" ? (done: (value: unknown) => void) => done(answer) : () => brokenQuery(answer)) });
}
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("AI connector keys", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.organizations(id uuid primary key);
      create table public.profiles(id uuid primary key);
      insert into public.organizations values ('${ORG}'), ('${OTHER_ORG}');
      insert into public.profiles values ('${USER}');
    `);
    await db.exec(readFileSync("supabase/migrations/20261226090000_ai_connect.sql", "utf8"));
    supabase = createPgSupabase(db, []) as unknown as SupabaseClient;
  }, 60_000);
  afterAll(() => db.close());
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await db.exec("delete from ai_connections");
  });
  afterEach(() => vi.useRealTimers());

  it("exchanges a code once and stores no plain secret", async () => {
    const { code } = await start();
    const pair = await exchange(code);
    expect(pair.accessToken).toMatch(/^pbai_at_[a-f0-9]{64}$/);
    expect(pair.refreshToken).toMatch(/^pbai_rt_[a-f0-9]{64}$/);
    expect(pair.expiresIn).toBe(3600);
    const { rows } = await db.query("select * from ai_connection_secrets");
    for (const secret of [code, pair.accessToken, pair.refreshToken]) expect(JSON.stringify(rows)).not.toContain(secret);
    expect(await authenticateAccessToken(supabase, pair.accessToken)).toMatchObject({
      organizationId: ORG,
      userId: USER,
      clientKey: "chatgpt",
    });
  });

  it("lets only one of two simultaneous exchanges win", async () => {
    const { code } = await start();
    const results = await Promise.allSettled([exchange(code), exchange(code)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });

  it("ends the connection when a used code is replayed", async () => {
    const { code } = await start();
    const pair = await exchange(code);
    await expect(exchange(code)).rejects.toBeInstanceOf(AiGrantError);
    expect(await authenticateAccessToken(supabase, pair.accessToken)).toBeNull();
  });

  it.each([
    ["wrong verifier", { codeVerifier: "x".repeat(64) }],
    ["wrong return address", { redirectUri: "https://evil.example/cb" }],
    ["another app", { client: CLAUDE }],
  ])("refuses a code with %s, and burns it", async (_name, override) => {
    const { code } = await start();
    await expect(exchange(code, override)).rejects.toBeInstanceOf(AiGrantError);
    await expect(exchange(code)).rejects.toBeInstanceOf(AiGrantError);
  });

  it("refuses a code after 5 minutes and an access key after 1 hour", async () => {
    const late = await start();
    wait(301_000);
    await expect(exchange(late.code)).rejects.toBeInstanceOf(AiGrantError);
    const pair = await exchange((await start()).code);
    wait(3_601_000);
    expect(await authenticateAccessToken(supabase, pair.accessToken)).toBeNull();
  });

  it("survives a refresh retried within 60 seconds", async () => {
    const first = await exchange((await start()).code);
    await refresh(first.refreshToken);
    wait(30_000);
    const retried = await refresh(first.refreshToken);
    expect(await authenticateAccessToken(supabase, retried.accessToken)).not.toBeNull();
  });

  it("ends the connection when an old refresh key is reused later", async () => {
    const first = await exchange((await start()).code);
    const second = await refresh(first.refreshToken);
    wait(61_000);
    await expect(refresh(first.refreshToken)).rejects.toBeInstanceOf(AiGrantError);
    expect(await authenticateAccessToken(supabase, second.accessToken)).toBeNull();
  });

  // 1 and 2 save the new keys, 4 spends the old one. 3 is the tidy-up, tested next.
  it.each([1, 2, 4])("stays connected when storage call %i fails during a refresh and the app retries later", async (failing) => {
    const first = await exchange((await start()).code);
    let calls = 0;
    const flaky = {
      from: (table: string) => {
        const query = supabase.from(table);
        const fail = { error: { message: "timeout" }, data: null };
        const wrap = (real: () => unknown) => () => (table === "ai_connection_secrets" && ++calls === failing ? brokenQuery(fail) : real());
        return Object.assign(Object.create(query), {
          select: query.select.bind(query),
          insert: (row: never) => wrap(() => query.insert(row))(),
          update: (row: never) => wrap(() => query.update(row))(),
          delete: () => wrap(() => query.delete())(),
        });
      },
    } as unknown as SupabaseClient;
    const attempt = await refreshTokens(flaky, { refreshToken: first.refreshToken, client: CHATGPT }).catch((error: unknown) => error);
    expect(attempt).not.toBeInstanceOf(AiGrantError);
    expect(calls).toBeGreaterThanOrEqual(failing);
    wait(600_000);
    const retried = await refresh(first.refreshToken);
    expect(await authenticateAccessToken(supabase, retried.accessToken)).not.toBeNull();
  });

  it("does not fail a refresh because old keys could not be tidied up", async () => {
    const first = await exchange((await start()).code);
    const noDelete = {
      from: (table: string) => {
        const query = supabase.from(table);
        return Object.assign(Object.create(query), {
          select: query.select.bind(query), insert: query.insert.bind(query), update: query.update.bind(query),
          delete: () => brokenQuery({ data: null, error: { message: "timeout" } }),
        });
      },
    } as unknown as SupabaseClient;
    const pair = await refreshTokens(noDelete, { refreshToken: first.refreshToken, client: CHATGPT });
    expect(await authenticateAccessToken(supabase, pair.accessToken)).not.toBeNull();
  });

  it("refuses a refresh key from another app or after 60 days", async () => {
    const first = await exchange((await start()).code);
    await expect(refresh(first.refreshToken, CLAUDE)).rejects.toBeInstanceOf(AiGrantError);
    wait(60 * 86_400_000 + 1000);
    await expect(refresh(first.refreshToken)).rejects.toBeInstanceOf(AiGrantError);
  });

  it("revokes at once, and only inside the right workspace", async () => {
    const { connectionId, code } = await start();
    const pair = await exchange(code);
    expect(await revokeConnection(supabase, OTHER_ORG, connectionId, USER)).toBe(false);
    expect(await authenticateAccessToken(supabase, pair.accessToken)).not.toBeNull();
    expect(await revokeConnection(supabase, ORG, connectionId, USER)).toBe(true);
    expect(await authenticateAccessToken(supabase, pair.accessToken)).toBeNull();
    await expect(refresh(pair.refreshToken)).rejects.toBeInstanceOf(AiGrantError);
  });

  it("throws on a database fault instead of calling the key invalid", async () => {
    const failed = { data: null, error: { message: "down" } };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => failed };
    const broken = { from: () => query } as unknown as SupabaseClient;
    await expect(authenticateAccessToken(broken, `pbai_at_${"a".repeat(64)}`)).rejects.toThrow("down");
  });

  it("treats an unreadable expiry as expired", async () => {
    const row = { id: "s", connection_id: "c", expires_at: "not a date", used_at: null };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
    const odd = { from: () => query } as unknown as SupabaseClient;
    expect(await authenticateAccessToken(odd, `pbai_at_${"a".repeat(64)}`)).toBeNull();
  });

  it("ignores malformed keys without a lookup", async () => {
    const untouched = { from: () => { throw new Error("looked up"); } } as unknown as SupabaseClient;
    for (const token of [null, "", "pb_live_x", "pbai_at_short", `pbai_rt_${"a".repeat(64)}`]) {
      expect(await authenticateAccessToken(untouched, token)).toBeNull();
    }
  });

  it("clears long-expired secrets when the connection refreshes", async () => {
    const first = await exchange((await start()).code);
    wait(2 * 86_400_000);
    await refresh(first.refreshToken);
    const { rows } = await db.query<{ kind: string }>("select kind from ai_connection_secrets order by kind");
    expect(rows.map((row) => row.kind)).toEqual(["access", "refresh", "refresh"]);
  });
});
