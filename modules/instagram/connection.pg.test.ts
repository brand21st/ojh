import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { encryptSecret } from "@/lib/security/crypto";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";
import type { Permission } from "@/types/domain";

/** Real tables and the real Instagram client. Only Meta's answers, the mail server and the sign-in are stand-ins. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});
const mocks = vi.hoisted(() => ({ db: null as unknown, ctx: vi.fn(), sendMail: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db, hasAdminClient: () => true }));
vi.mock("@/lib/api/context", async (original) => ({ ...(await original<object>()), requireTenant: mocks.ctx }));
vi.mock("nodemailer", () => ({ createTransport: () => ({ sendMail: mocks.sendMail }) }));

import { GET as callback } from "@/app/api/instagram/callback/route";
import {
  INSTAGRAM_STATE_COOKIE,
  disconnect,
  finishConnect,
  loadConnection,
  loadToken,
  markReconnectNeeded,
  renewDueTokens,
  startConnect,
} from "@/modules/instagram/connection";
import { deleteAccountData, deletionState } from "@/modules/instagram/privacy";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const ASHA = "40000000-0000-4000-8000-0000000000a1";
const RAVI = "40000000-0000-4000-8000-0000000000a2";
const IG = "17841405793187218";
const IG_2 = "17841405793187219";
const TOKEN = "IGAA-private-token";
const ALL = "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_manage_insights";
const DAY = 86_400_000;

let pg: PGlite;
const db = () => mocks.db as SupabaseClient;
const member = (organizationId = ORG, userId = ASHA): TenantContext => ({
  userId, email: null, fullName: null, organizationId, organizationName: "Shop", role: "OWNER", permissions: ["integrations.manage" as Permission],
});

type Answer = { status?: number; body: unknown } | "down";
let meta: Record<"code" | "long" | "refresh" | "me" | "subscribe" | "unsubscribe", Answer>;
let calls: string[];
/** Runs just before Meta answers, to place another request in the middle of this one. */
let before: Partial<Record<keyof typeof meta, () => Promise<unknown>>>;

const metaFetch = async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  const name = url.includes("api.instagram.com") ? "code"
    : url.includes("/refresh_access_token") ? "refresh"
    : url.includes("/access_token") ? "long"
    : url.includes("/me?") ? "me"
    : init?.method === "DELETE" ? "unsubscribe" : "subscribe";
  calls.push(name);
  await before[name]?.();
  const answer = meta[name];
  if (answer === "down") throw new TypeError("fetch failed");
  return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
};
const refused = (code: number): Answer => ({ status: 400, body: { error: { code, message: "from Meta" } } });

const rows = async (sql = "select * from instagram_connections order by created_at", params: unknown[] = []) =>
  (await pg.query<Record<string, unknown>>(sql, params)).rows;
const connect = (ctx = member()) => {
  const { state } = startConnect(ctx);
  return finishConnect(db(), { ctx, state, cookieState: state, code: "one-time" });
};
const seed = async (input: { org?: string; ig?: string; expires?: number; age?: number; status?: string; token?: string } = {}) =>
  (await rows(
    `insert into instagram_connections (organization_id, ig_user_id, username, encrypted_token, token_expires_at, token_issued_at, status)
     values ($1, $2, 'demoshop', $3, $4, $5, $6) returning *`,
    [
      input.org ?? ORG, input.ig ?? IG, encryptSecret(input.token ?? TOKEN),
      new Date(Date.now() + (input.expires ?? 5) * DAY).toISOString(),
      new Date(Date.now() - (input.age ?? 55) * DAY).toISOString(), input.status ?? "CONNECTED",
    ]
  ))[0] as { id: string; encrypted_token: string };
const visit = (query: string, cookie?: string) =>
  callback(new NextRequest(`http://evil.test/api/instagram/callback?${query}`, cookie ? { headers: { cookie: `${INSTAGRAM_STATE_COOKIE}=${cookie}` } } : {}));
const location = (response: Response) => response.headers.get("location");
const page = (reason: string) => expect.stringMatching(new RegExp(`^(http://localhost:3000|https://www\\.postbus\\.in)/dashboard/integrations/instagram\\?instagram=${reason}$`));

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.organizations(id uuid primary key, name text);
    create table public.profiles(id uuid primary key, email text);
    create table public.organization_members(organization_id uuid, user_id uuid, role text, status text not null default 'ACTIVE');
    create table public.notifications(id uuid primary key default gen_random_uuid(), organization_id uuid, type text, title text, body text, entity_type text, entity_id uuid);
    create table public.products(id uuid primary key);
    create table public.orders(id uuid primary key);
    insert into organizations values ('${ORG}', 'Demo Shop'), ('${OTHER_ORG}', 'Rival Traders');
    insert into profiles values ('${ASHA}', 'asha@shop.test'), ('${RAVI}', 'ravi@shop.test');
    insert into organization_members(organization_id, user_id, role) values ('${ORG}', '${ASHA}', 'OWNER'), ('${ORG}', '${RAVI}', 'ADMIN'), ('${OTHER_ORG}', '${RAVI}', 'OWNER');
  `);
  for (const file of ["090000_instagram_automation", "094000_instagram_sweep", "100000_instagram_campaigns"]) await pg.exec(readFileSync(`supabase/migrations/20261227${file}.sql`, "utf8"));
  mocks.db = createPgSupabase(pg, []);
}, 60_000);
afterAll(() => pg.close());
beforeEach(async () => {
  await pg.exec("delete from instagram_connections; delete from notifications;");
  meta = {
    code: { body: { access_token: "IGAA-short", user_id: 27000000000000001, permissions: ALL } },
    long: { body: { access_token: TOKEN, expires_in: 5183944 } },
    refresh: { body: { access_token: "IGAA-renewed", expires_in: 5183944 } },
    me: { body: { user_id: IG, username: "demoshop", account_type: "BUSINESS" } },
    subscribe: { body: { success: true } },
    unsubscribe: { body: { success: true } },
  };
  calls = [];
  before = {};
  mocks.sendMail.mockReset().mockResolvedValue({});
  mocks.ctx.mockReset().mockImplementation(async () => member());
  vi.stubGlobal("fetch", metaFetch);
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "*");
  vi.stubEnv("INSTAGRAM_APP_ID", "990602627938098");
  vi.stubEnv("INSTAGRAM_APP_SECRET", "private-app-secret");
  vi.stubEnv("TEAM_SMTP_HOST", "smtp.test");
  vi.stubEnv("TEAM_SMTP_FROM_EMAIL", "hello@postbus.test");
  vi.stubEnv("TEAM_EMAIL_TEST_RECIPIENT", "");
  vi.stubEnv("TEAM_INVITE_EMAIL_ENABLED", "");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a login during a deletion request", () => {
  const request = async () => deleteAccountData(db(), { userId: String((await rows())[0].app_scoped_id), issuedAt: new Date(Date.now() - 60_000) });
  const oldLogin = async () => {
    await connect();
    await pg.exec("update instagram_connections set username = 'before', login_at = now() - interval '55 days', token_issued_at = now() - interval '1 day'");
  };

  it("is protected, and the request does not say that all was deleted", async () => {
    await oldLogin();
    before.unsubscribe = connect;
    const code = await request();
    expect(await rows()).toEqual([expect.objectContaining({ ig_user_id: IG, username: "demoshop", status: "CONNECTED", deletion_code: null, encrypted_token: expect.any(String) })]);
    expect(await deletionState(db(), code)).toBe("kept");
    expect(JSON.stringify(vi.mocked(console.info).mock.calls) + JSON.stringify(vi.mocked(console.log).mock.calls)).toContain("instagram.deletion_kept");
  });

  it("gets its own row when the old one was emptied just before the save", async () => {
    await oldLogin();
    // Between the last look for a row and the save.
    const real = mocks.db as { from: (table: string) => { update: (values: Record<string, unknown>) => unknown } };
    const from = real.from.bind(real);
    let emptied = false;
    vi.spyOn(real, "from").mockImplementation((table) => {
      const query = from(table);
      const update = query.update.bind(query);
      query.update = (values) => {
        const saved = update(values) as { eq: (column: string, value: unknown) => unknown; maybeSingle: () => Promise<unknown>; single: () => Promise<unknown> };
        for (const end of ["maybeSingle", "single"] as const) {
          const run = saved[end].bind(saved);
          saved[end] = async () => {
            if (!emptied && values.login_at) {
              emptied = true;
              await pg.exec("update instagram_connections set ig_user_id = 'deleted:' || id, status = 'DISCONNECTED', deletion_code = 'code'");
            }
            return run();
          };
        }
        return saved as never;
      };
      return query;
    });
    await connect();
    expect(emptied).toBe(true);
    expect((await rows()).map(({ ig_user_id, status }) => [String(ig_user_id).slice(0, 8), status])).toEqual([["deleted:", "DISCONNECTED"], [IG.slice(0, 8), "CONNECTED"]]);
  });

  it("keeps the time of the login when the token is renewed", async () => {
    await oldLogin();
    const [{ login_at: loginAt }] = await rows();
    await pg.exec("update instagram_connections set token_expires_at = now() + interval '5 days', token_issued_at = now() - interval '50 days'");
    expect(await renewDueTokens(db())).toBe(1);
    expect((await rows())[0].login_at).toEqual(loginAt);
  });
});

describe("connecting", () => {
  it("saves an encrypted token and subscribes", async () => {
    const connection = await connect();
    const [row] = await rows();
    expect(row).toMatchObject({
      organization_id: ORG, ig_user_id: IG, username: "demoshop", status: "CONNECTED", connected_by: ASHA,
      ai_on: false, comments_on: false, stories_on: false,
    });
    expect(row.encrypted_token).not.toContain(TOKEN);
    expect(await loadToken(db(), connection.id)).toBe(TOKEN);
    expect(calls).toEqual(["code", "long", "me", "subscribe"]);
    expect((row.token_expires_at as Date).getTime()).toBeGreaterThan(Date.now() + 59 * DAY);
    expect(connection).toEqual(await loadConnection(db(), ORG));
    expect(JSON.stringify(connection)).not.toContain(String(row.encrypted_token));
  });

  it("refuses a wrong, reused or missing state", async () => {
    const { state, url } = startConnect(member());
    expect(new URL(url).searchParams.get("state")).toBe(state);
    expect(state).not.toContain(ORG);
    const attempt = (input: { state?: string | null; cookieState?: string; ctx?: TenantContext }) =>
      finishConnect(db(), { ctx: member(), state, cookieState: state, code: "one-time", ...input });
    for (const input of [
      { state: null }, { cookieState: undefined }, { state: startConnect(member()).state }, { state: "a.b", cookieState: "a.b" },
      { ctx: member(OTHER_ORG) }, { ctx: member(ORG, RAVI) },
    ]) {
      await expect(attempt(input)).rejects.toMatchObject({ details: { reason: "expired" } });
    }
    expect(calls).toEqual([]);

    // The first visit takes the cookie away, so the same address does not work twice.
    const first = await visit(`code=c&state=${state}`, state);
    expect(location(first)).toEqual(page("connected"));
    expect(first.headers.get("set-cookie")).toMatch(new RegExp(`^${INSTAGRAM_STATE_COOKIE}=;.*(Max-Age=0|1970)`, "i"));
    calls = [];
    expect(location(await visit(`code=c&state=${state}`))).toEqual(page("expired"));
    expect(calls).toEqual([]);
  });

  const grant = (permissions: string) => (meta.code = { body: { access_token: "IGAA-short", user_id: "27", permissions } });
  const insights = async () => (await rows()).map((row) => row.insights_allowed);

  it("connects without the insights permission and saves insights_allowed false", async () => {
    // Connected before this permission existed.
    await seed({ status: "RECONNECT_NEEDED" });
    expect(await insights()).toEqual([false]);
    await connect();
    expect(await insights()).toEqual([true]);
    // Unticked at a later login: the earlier answer must not stay.
    grant(ALL.replace(",instagram_business_manage_insights", ""));
    expect(await connect()).toMatchObject({ status: "CONNECTED" });
    expect(await insights()).toEqual([false]);
  });

  it("still refuses when messages or comments was unticked", async () => {
    grant("instagram_business_basic,instagram_business_manage_comments,instagram_business_manage_insights");
    await expect(connect()).rejects.toThrow(/messages/);
    grant("instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_insights");
    await expect(connect()).rejects.toThrow(/comments/);
    expect(await rows()).toEqual([]);
    expect(calls).not.toContain("subscribe");
  });

  it("returns a cancelled login to the page with a reason", async () => {
    const { state } = startConnect(member());
    const response = await visit(`error=access_denied&error_reason=user_denied&error_description=raw+words&state=${state}`, state);
    expect(location(response)).toMatch(/\?instagram=cancelled$/);
    expect(calls).toEqual([]);
  });

  it("refuses a personal account", async () => {
    meta.me = { body: { user_id: IG, username: "asha", account_type: "PERSONAL" } };
    await expect(connect()).rejects.toThrow(/professional account/);
    expect(await rows()).toEqual([]);
  });

  it("refuses an account connected to another workspace", async () => {
    await seed({ org: OTHER_ORG });
    const error = await connect().catch((reason: AppError) => reason);
    expect(error).toMatchObject({ code: "CONFLICT", details: { reason: "taken" } });
    expect((error as AppError).message).toMatch(/another PostBus workspace/);
    expect((error as AppError).message).not.toMatch(/Rival|4000/);
    expect(calls).not.toContain("subscribe");
  });

  it("gives the same answer when another workspace takes the account at the last moment", async () => {
    before.subscribe = () => seed({ org: OTHER_ORG });
    await expect(connect()).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "taken" } });
    expect(await rows("select * from instagram_connections where organization_id = $1", [ORG])).toEqual([]);
    // Turning events off here would silence the workspace that has the account.
    expect(calls).not.toContain("unsubscribe");
  });

  it("asks to disconnect first when this workspace has a different account", async () => {
    await seed({ ig: IG_2 });
    await expect(connect()).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "other_account" } });
    expect(await rows()).toHaveLength(1);
  });

  it("keeps one row when the same account finishes twice at once", async () => {
    const results = await Promise.all([connect(), connect()]);
    expect(results[0].id).toBe(results[1].id);
    expect(await rows()).toHaveLength(1);
  });

  it("reuses the old row for the same account and makes a new one for a different account", async () => {
    const first = await connect();
    await pg.exec("update instagram_connections set ai_on = true, comments_on = true, stories_on = true, shop_facts = 'Open 9 to 6'");
    await disconnect(db(), ORG);
    const again = await connect();
    expect(again).toMatchObject({ id: first.id, status: "CONNECTED", aiOn: false, commentsOn: false, storiesOn: false, shopFacts: "Open 9 to 6" });

    await disconnect(db(), ORG);
    meta.me = { body: { user_id: IG_2, username: "second", account_type: "MEDIA_CREATOR" } };
    const second = await connect();
    expect(second.id).not.toBe(first.id);
    // The live row wins even when it is the older one.
    await disconnect(db(), ORG);
    expect((await loadConnection(db(), ORG))?.id).toBe(second.id);
    meta.me = { body: { user_id: IG, username: "demoshop", account_type: "BUSINESS" } };
    await connect();
    expect((await loadConnection(db(), ORG))?.id).toBe(first.id);
  });

  it("still counts an automatic message sent before the same account was disconnected and connected again", async () => {
    const claim = async (id: string) =>
      (await rows("select instagram_claim_rule_send($1, $2, 'comment', 'person', 'post', 24) as sent", [ORG, id]))[0].sent;
    expect(await claim((await connect()).id)).toBe(true);
    await disconnect(db(), ORG);
    expect(await claim((await connect()).id)).toBe(false);
  });

  it("keeps both waits that Instagram asked for when the owner connects again", async () => {
    await connect();
    await pg.exec("update instagram_connections set status = 'RECONNECT_NEEDED', send_after = now() + interval '10 minutes', slow_downs = 1, comments_after = now() + interval '20 minutes', comment_slow_downs = 2");
    const [before] = await rows();
    const { sendAfter, commentsAfter } = await connect();
    const [{ send_after, slow_downs, comments_after, comment_slow_downs }] = await rows();
    expect({ send_after, slow_downs, comments_after, comment_slow_downs }).toEqual({
      send_after: before.send_after, slow_downs: 1, comments_after: before.comments_after, comment_slow_downs: 2,
    });
    expect([sendAfter, commentsAfter].map((time) => new Date(time!))).toEqual([before.send_after, before.comments_after]);
  });

  it("does not look connected when Instagram refuses to turn on events", async () => {
    meta.subscribe = "down";
    await expect(connect()).rejects.toMatchObject({ details: { reason: "login_failed" } });
    expect(await rows()).toEqual([]);
    const old = await seed({ status: "RECONNECT_NEEDED" });
    await expect(connect()).rejects.toMatchObject({ details: { reason: "login_failed" } });
    expect(await rows()).toMatchObject([{ id: old.id, status: "RECONNECT_NEEDED", encrypted_token: old.encrypted_token }]);
  });

  it("asks for a new login when the code fails, and trades it only once", async () => {
    meta.code = "down";
    const { state } = startConnect(member());
    expect(location(await visit(`code=c&state=${state}`, state))).toEqual(page("login_failed"));
    expect(calls).toEqual(["code"]);
  });

  it("sends every other failure back to the page without raw words", async () => {
    const { state } = startConnect(member());
    const go = () => visit(`code=c&state=${state}`, state);
    expect(location(await visit("error=server_error&error_description=raw"))).toEqual(page("login_failed"));
    expect(location(await visit(`state=${state}`, state))).toEqual(page("login_failed"));
    mocks.ctx.mockRejectedValue(new AppError(ERROR_CODES.AUTH_REQUIRED, "Please sign in."));
    expect(location(await go())).toEqual(page("signed_out"));
    mocks.ctx.mockRejectedValue(new AppError(ERROR_CODES.FORBIDDEN, "No."));
    expect(location(await go())).toEqual(page("not_allowed"));
    mocks.ctx.mockRejectedValue(new Error("private detail"));
    expect(location(await go())).toEqual(page("failed"));
  });

  it("answers 404 at the return address while Instagram is closed", async () => {
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", OTHER_ORG);
    const { state } = startConnect(member());
    expect((await visit(`code=c&state=${state}`, state)).status).toBe(404);
    vi.stubEnv("INSTAGRAM_ENABLED", "false");
    expect((await visit("error=access_denied")).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("renewing", () => {
  it("renews tokens with under 10 days left and older than 24 hours", async () => {
    const due = await seed({ expires: 9.9, age: 1.1 });
    const early = await seed({ org: OTHER_ORG, ig: IG_2, expires: 10.1, age: 50 });
    expect(await renewDueTokens(db())).toBe(1);
    expect(await loadToken(db(), due.id)).toBe("IGAA-renewed");
    expect(await loadToken(db(), early.id)).toBe(TOKEN);
    const [row] = await rows("select * from instagram_connections where id = $1", [due.id]);
    expect((row.token_expires_at as Date).getTime()).toBeGreaterThan(Date.now() + 59 * DAY);
    expect(await renewDueTokens(db())).toBe(0);

    await pg.query("update instagram_connections set token_expires_at = now() + interval '5 days', token_issued_at = now() - interval '23 hours'");
    expect(await renewDueTokens(db())).toBe(0);
    expect(calls).toEqual(["refresh"]);
  });

  it("marks Reconnect needed and emails the owner once when renewal is refused", async () => {
    // Outside production, mail goes only to a test inbox. This checks who gets it for real.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("POSTBUS_ENV", "");
    const { id } = await seed();
    meta.refresh = refused(190);
    // Two minute jobs at the same time.
    expect(await Promise.all([renewDueTokens(db()), renewDueTokens(db())])).toEqual([0, 0]);
    await markReconnectNeeded(db(), id);
    expect(await rows()).toMatchObject([{ id, status: "RECONNECT_NEEDED" }]);
    expect(await loadToken(db(), id)).toBeNull();
    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    const mail = mocks.sendMail.mock.calls[0][0];
    expect(mail).toMatchObject({ to: ["asha@shop.test"], subject: expect.stringContaining("Instagram") });
    expect(mail.text).toContain("/dashboard/integrations/instagram");
    expect(await rows("select organization_id, type, entity_id from notifications")).toEqual([
      { organization_id: ORG, type: "instagram.reconnect_needed", entity_id: id },
    ]);
  });

  it("keeps the token when renewal fails for a temporary reason", async () => {
    const { id } = await seed();
    for (const answer of ["down", refused(2), refused(4)] as Answer[]) {
      meta.refresh = answer;
      expect(await renewDueTokens(db())).toBe(0);
      expect(await loadToken(db(), id)).toBe(TOKEN);
    }
    expect(mocks.sendMail).not.toHaveBeenCalled();
    expect(await rows("select * from notifications")).toEqual([]);
  });

  it("asks to reconnect without calling Instagram once the token has run out", async () => {
    await seed({ expires: -0.1 });
    expect(await renewDueTokens(db())).toBe(0);
    expect(await rows()).toMatchObject([{ status: "RECONNECT_NEEDED" }]);
    expect(calls).toEqual([]);
  });

  it("does not undo a new login or a disconnect that happens during a renewal", async () => {
    const { id } = await seed();
    before.refresh = () => connect();
    meta.refresh = refused(190);
    await renewDueTokens(db());
    expect(await rows()).toMatchObject([{ id, status: "CONNECTED" }]);

    await pg.exec("update instagram_connections set token_expires_at = now() + interval '5 days', token_issued_at = now() - interval '55 days'");
    before.refresh = () => disconnect(db(), ORG);
    meta.refresh = { body: { access_token: "IGAA-renewed", expires_in: 5183944 } };
    expect(await renewDueTokens(db())).toBe(0);
    expect(await rows()).toMatchObject([{ id, status: "DISCONNECTED", encrypted_token: null }]);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it("keeps a token Instagram rejects until under 2 days remain", async () => {
    const early = await seed({ expires: 2.1 });
    const late = await seed({ org: OTHER_ORG, ig: IG_2, expires: 1.9 });
    meta.refresh = refused(100);
    expect(await renewDueTokens(db())).toBe(0);
    expect(calls).toEqual(["refresh", "refresh"]);
    expect(await loadToken(db(), early.id)).toBe(TOKEN);
    expect(await loadToken(db(), late.id)).toBeNull();
    expect(await rows("select organization_id, status from instagram_connections order by organization_id")).toEqual([
      { organization_id: ORG, status: "CONNECTED" }, { organization_id: OTHER_ORG, status: "RECONNECT_NEEDED" },
    ]);
    expect(await rows("select organization_id from notifications")).toEqual([{ organization_id: OTHER_ORG }]);
    // The kept token is tried again on the next run.
    meta.refresh = { body: { access_token: "IGAA-renewed", expires_in: 5183944 } };
    expect(await renewDueTokens(db())).toBe(1);
    expect(await loadToken(db(), early.id)).toBe("IGAA-renewed");
  });

  it("does not email a suspended owner", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("POSTBUS_ENV", "");
    await pg.query("insert into organization_members values ($1, $2, 'OWNER', 'SUSPENDED')", [ORG, RAVI]);
    try {
      await markReconnectNeeded(db(), (await seed()).id);
      expect(mocks.sendMail.mock.calls.map(([mail]) => mail.to)).toEqual([["asha@shop.test"]]);
    } finally {
      await pg.query("delete from organization_members where organization_id = $1 and status = 'SUSPENDED'", [ORG]);
    }
  });

  it("goes on when the email cannot be sent", async () => {
    vi.stubEnv("TEAM_EMAIL_TEST_RECIPIENT", "test@postbus.test");
    mocks.sendMail.mockRejectedValue(new Error("smtp down"));
    const { id } = await seed();
    await markReconnectNeeded(db(), id);
    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    expect(await rows()).toMatchObject([{ status: "RECONNECT_NEEDED" }]);
  });
});

describe("disconnecting", () => {
  it("deletes the token on disconnect even if Meta is down", async () => {
    const { id } = await seed();
    await seed({ org: OTHER_ORG, ig: IG_2 });
    await pg.exec("update instagram_connections set ai_on = true, comments_on = true, stories_on = true");
    meta.unsubscribe = "down";
    let during: Record<string, unknown>[] = [];
    before.unsubscribe = async () => { during = await rows("select * from instagram_connections where id = $1", [id]); };
    await disconnect(db(), ORG);
    expect(calls).toEqual(["unsubscribe"]);
    // Automation is already off while we wait for Meta, and no other workspace can take the account yet.
    expect(during).toMatchObject([{ status: "CONNECTED", ai_on: false, comments_on: false, stories_on: false }]);
    expect(await rows("select * from instagram_connections where id = $1", [id])).toMatchObject([
      { status: "DISCONNECTED", encrypted_token: null, token_expires_at: null, token_issued_at: null, ai_on: false },
    ]);
    expect(await loadToken(db(), id)).toBeNull();
    expect(await rows("select * from instagram_connections where organization_id = $1", [OTHER_ORG])).toMatchObject([{ status: "CONNECTED", ai_on: true }]);
    await disconnect(db(), ORG);
    expect(calls).toEqual(["unsubscribe"]);
  });

  it("leaves every switch off when a teammate turns them on during the disconnect", async () => {
    await seed();
    before.unsubscribe = () => pg.exec("update instagram_connections set ai_on = true, comments_on = true, stories_on = true");
    await disconnect(db(), ORG);
    expect(await rows()).toMatchObject([{ status: "DISCONNECTED", ai_on: false, comments_on: false, stories_on: false }]);
  });

  it("deletes a token it can no longer read", async () => {
    await seed();
    await pg.exec("update instagram_connections set encrypted_token = 'broken'");
    await disconnect(db(), ORG);
    expect(await rows()).toMatchObject([{ status: "DISCONNECTED", encrypted_token: null }]);
  });
});
