import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

/** Real campaign, send, product and store tables. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});

import {
  archiveCampaign,
  campaignSchema,
  campaignStatus,
  deleteDraft,
  endCampaign,
  launchCampaign,
  overlappingCampaigns,
  pauseCampaign,
  pickCampaign,
  resumeCampaign,
  saveCampaign,
  type Campaign,
} from "@/modules/instagram/campaigns";
import { campaignDetail } from "@/modules/instagram/campaign-dashboard";
import { chosenProducts } from "@/modules/instagram/products";
import { ORG, OTHER_ORG, addProduct, addSizes, createShopDb, resetShops } from "@/modules/instagram/reply.testkit";

const USER = "40000000-0000-4000-8000-0000000000aa";
const MISSING = "40000000-0000-4000-8000-0000000000ff";
const HOUR = 60 * 60_000;
const later = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const steps = { launchCampaign, pauseCampaign, resumeCampaign, endCampaign, archiveCampaign, deleteDraft };

let pg: PGlite;
let admin: SupabaseClient;
let saree: string;
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const row = async (id: string) => (await rows("select * from instagram_campaigns where id = $1", [id]))[0];
const connection = async (org = ORG) => (await rows<{ id: string; comments_on: boolean }>("select id, comments_on from instagram_connections where organization_id = $1 and status <> 'DISCONNECTED'", [org]))[0];

const input = (over: Record<string, unknown> = {}) =>
  campaignSchema.parse({ name: "Onam sarees", posts: ["reel"], words: ["price"], products: { mode: "pick", ids: [saree] }, message: "Here it is", publicReplies: ["Sent!"], startsAt: null, endsAt: null, ...over });
const save = (over: Record<string, unknown> = {}, id?: string) => saveCampaign(admin, ORG, USER, input(over), id);
const launched = async (over: Record<string, unknown> = {}) => launchCampaign(admin, ORG, (await save(over)).id);
const status = (campaign: Campaign | void) => campaignStatus(campaign as Campaign, new Date());
const set = (id: string, change: string) => rows(`update instagram_campaigns set ${change} where id = $1`, [id]);
async function send(campaign: Campaign, comment: string, product = saree) {
  const [{ id }] = await rows<{ id: string }>(
    `insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, person_id, state, answered_at)
     values ($1, $2, $3, 'reel', $4, 'person', 'sent', now()) returning id`, [ORG, campaign.connectionId, campaign.id, comment]);
  await rows("insert into instagram_clicks (code, organization_id, product_id, campaign_send_id) values ($1, $2, $3, $4)", [comment, ORG, product, id]);
}
/** The database fails for calls that `fails` picks. Its message must never reach a seller. */
const SECRET = "canceling statement: secret detail";
function failing(fails: (table: string, method: string) => boolean) {
  return {
    ...admin,
    from(table: string) {
      const query = admin.from(table);
      const broken = { then: (ok: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "57014", message: SECRET } }).then(ok) };
      const chain: unknown = new Proxy(broken, { get: (target, key) => (key === "then" ? target.then : () => chain) });
      for (const method of ["limit", "in", "update", "eq"] as const) if (fails(table, method)) Object.assign(query, { [method]: () => chain });
      return query;
    },
  } as unknown as SupabaseClient;
}
/** Runs `change` once, just before the next write to the campaigns: another person was quicker. */
function racing(change: () => Promise<unknown>) {
  let done = false;
  return {
    ...admin,
    from(table: string) {
      const query = admin.from(table);
      if (table !== "instagram_campaigns") return query;
      for (const name of ["update", "delete"] as const) {
        const write = (query[name] as (values?: unknown) => object).bind(query);
        Object.assign(query, {
          [name]: (values?: unknown) => {
            const written = write(values) as { then: PromiseLike<unknown>["then"] };
            const then = written.then.bind(written);
            written.then = ((ok: never, bad: never) => (done ? Promise.resolve() : ((done = true), change())).then(() => then(ok, bad))) as typeof written.then;
            return written;
          },
        });
      }
      return query;
    },
  } as unknown as SupabaseClient;
}

beforeAll(async () => {
  ({ pg, admin } = await createShopDb());
}, 60_000);
afterAll(() => pg.close());
beforeEach(async () => {
  await resetShops(pg);
  await rows("insert into profiles (id) values ($1) on conflict do nothing", [USER]);
  saree = await addProduct(pg, "Green Saree");
});

describe("saving", () => {
  it("saves a draft on the connected account and changes it", async () => {
    const { id: connectionId } = await connection();
    const draft = await save();
    expect(draft).toMatchObject({ connectionId, ...input(), launchedAt: null });
    expect(status(draft)).toBe("draft");
    expect(await row(draft.id)).toMatchObject({ organization_id: ORG, created_by: USER });

    const other = { name: "All", posts: "all", words: [], products: { mode: "ai" }, startsAt: later(1), endsAt: later(2) };
    const changed = await save(other, draft.id);
    expect(changed).toMatchObject({ ...input(other), startsAt: expect.any(String), endsAt: expect.any(String), id: draft.id, connectionId });
    expect(Date.parse(changed.startsAt!)).toBe(Date.parse(other.startsAt));
    expect(await rows("select id from instagram_campaigns")).toHaveLength(1);
  });

  it("needs a connected account to create one", async () => {
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    await expect(save()).rejects.toMatchObject({ code: "INTEGRATION_NOT_CONNECTED" });
  });

  it("refuses products of another workspace", async () => {
    const theirs = await addProduct(pg, "Theirs", { org: OTHER_ORG });
    await expect(save({ products: { mode: "pick", ids: [saree, theirs] } })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const draft = await save();
    await expect(save({ products: { mode: "pick", ids: [theirs] } }, draft.id)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await row(draft.id)).toMatchObject({ product_ids: [saree] });
  });

  it("refuses an end that has passed", async () => {
    await expect(save({ endsAt: later(-1) })).rejects.toThrow("The end is in the past.");
    const draft = await save({ endsAt: later(1) });
    await set(draft.id, "ends_at = now() - interval '1 second'");
    await expect(launchCampaign(admin, ORG, draft.id)).rejects.toThrow("The end is in the past.");
  });

  it("refuses a 21st open campaign", async () => {
    const open: Campaign[] = [];
    for (let index = 0; index < 20; index++) open.push(await save({ name: `Campaign ${index}` }));
    await expect(save()).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/20 campaigns.*earlier Instagram account/) });
    // Changing one and other workspaces are not held back.
    await expect(save({ name: "Renamed" }, open[0].id)).resolves.toMatchObject({ name: "Renamed" });
    const theirs = await addProduct(pg, "Theirs", { org: OTHER_ORG });
    await expect(saveCampaign(admin, OTHER_ORG, USER, input({ products: { mode: "pick", ids: [theirs] } }))).resolves.toBeTruthy();

    await archiveCampaign(admin, ORG, open[0].id);
    await save();
    await expect(save()).rejects.toMatchObject({ code: "CONFLICT" });
    await launchCampaign(admin, ORG, open[1].id);
    await endCampaign(admin, ORG, open[1].id);
    await expect(save()).resolves.toBeTruthy();
  });

  it("keeps old sends unchanged when words and products are edited", async () => {
    const campaign = await launched();
    await send(campaign, "one");
    const before = [await rows("select * from instagram_campaign_sends"), await rows("select * from instagram_clicks")];
    const mug = await addProduct(pg, "Mug");
    // A comment is answered between the seller's read and write.
    const edit = input({ words: ["link"], products: { mode: "pick", ids: [mug] } });
    const edited = await saveCampaign(racing(() => send(campaign, "two")), ORG, USER, edit, campaign.id);

    expect(edited).toMatchObject({ words: ["link"], products: { mode: "pick", ids: [mug] }, launchedAt: campaign.launchedAt });
    await send(edited, "three", mug);
    expect([
      await rows("select * from instagram_campaign_sends where comment_id = 'one'"),
      await rows("select * from instagram_clicks where code = 'one'"),
    ]).toEqual(before);
    expect(await rows("select c.product_id from instagram_campaign_sends s join instagram_clicks c on c.campaign_send_id = s.id where s.campaign_id = $1 order by s.created_at", [campaign.id]))
      .toEqual([saree, saree, mug].map((product_id) => ({ product_id })));
    const comment = (text: string) => pickCampaign([edited], { mediaId: "reel", text, at: new Date() });
    expect([comment("price"), comment("link")?.id]).toEqual([null, campaign.id]);
  });
});

describe("launching", () => {
  it("turns comments_on on at launch", async () => {
    const draft = await save();
    expect((await connection()).comments_on).toBe(false);
    const campaign = await launchCampaign(admin, ORG, draft.id);
    expect(status(campaign)).toBe("active");
    expect((await connection()).comments_on).toBe(true);
    expect((await connection(OTHER_ORG)).comments_on).toBe(false);
  });

  it("does not move the launch when pressed again", async () => {
    const campaign = await launched();
    await set(campaign.id, "launched_at = launched_at - interval '1 hour'");
    const { launched_at } = await row(campaign.id);
    await launchCampaign(admin, ORG, campaign.id);
    expect((await row(campaign.id)).launched_at).toEqual(launched_at);

    // Both presses read the draft.
    const draft = await save();
    let first: Campaign | undefined;
    await expect(launchCampaign(racing(async () => (first = await launchCampaign(admin, ORG, draft.id))), ORG, draft.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row(draft.id)).launched_at).toEqual(new Date(first!.launchedAt!));
  });

  it("leaves campaign replies off when someone else was quicker", async () => {
    const draft = await save();
    await expect(launchCampaign(racing(() => save({ name: "Renamed" }, draft.id)), ORG, draft.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await row(draft.id)).toMatchObject({ name: "Renamed", launched_at: null });
    expect((await connection()).comments_on).toBe(false);
  });

  it.each([null, later(1)])("turns replies on at the next press when that step failed (start %s)", async (startsAt) => {
    const draft = await save({ startsAt });
    const broken = failing((table, method) => table === "instagram_connections" && method === "update");
    await expect(launchCampaign(broken, ORG, draft.id)).rejects.toThrow("could not turn on campaign replies");
    const { launched_at } = await row(draft.id);
    expect([launched_at, (await connection()).comments_on]).toEqual([expect.any(Date), false]);

    await launchCampaign(admin, ORG, draft.id);
    expect((await row(draft.id)).launched_at).toEqual(launched_at);
    expect((await connection()).comments_on).toBe(true);
  });

  it("does not show the seller what the database said", async () => {
    const small = await addProduct(pg, "Tee S");
    await addSizes(pg, "Tee", [["S", small]]);
    const draft = await save({ products: { mode: "pick", ids: [small] } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    for (const [table, method, step] of [["products", "in", "products"], ["products", "limit", "store"], ["product_groups", "in", "products"], ["storefront_settings", "eq", "store"]]) {
      log.mockClear();
      const error = await launchCampaign(failing((t, m) => t === table && m === method), ORG, draft.id).then(() => null, (cause: Error) => cause);
      // Only an AppError's message is shown.
      expect([error?.name, error?.message], `${table} ${method}`).toEqual(["Error", "Instagram: could not check the store and its products."]);
      const logged = log.mock.calls.flat().map(String).join("\n");
      expect(logged).toContain("instagram.store_check_failed");
      expect(logged).toMatch(new RegExp(`"step":"${step}","code":"(VALIDATION_ERROR|Error)"`));
      expect(logged).not.toContain("secret");
    }
    expect(await row(draft.id)).toMatchObject({ launched_at: null });
  });

  it("refuses to launch with a disconnected account, an unpublished store or products of another workspace", async () => {
    const draft = await save();
    const refused = async (message: string) => {
      await expect(launchCampaign(admin, ORG, draft.id)).rejects.toThrow(message);
      expect(await row(draft.id)).toMatchObject({ launched_at: null });
      expect(await rows("select id from instagram_connections where comments_on")).toEqual([]);
    };
    await rows("update instagram_connections set status = 'RECONNECT_NEEDED' where organization_id = $1", [ORG]);
    await refused("Connect Instagram again");
    await rows("update instagram_connections set status = 'DISCONNECTED' where organization_id = $1", [ORG]);
    await refused("Connect Instagram again");
    await rows("insert into instagram_connections (organization_id, ig_user_id) values ($1, 'new')", [ORG]);
    await refused("another Instagram account");
    await rows("delete from instagram_connections where ig_user_id = 'new'");
    await rows("update instagram_connections set status = 'CONNECTED' where organization_id = $1", [ORG]);

    await rows("update storefront_settings set published = false where organization_id = $1", [ORG]);
    await refused("Publish your store");
    await rows("update storefront_settings set published = true where organization_id = $1", [ORG]);

    const theirs = await addProduct(pg, "Theirs", { org: OTHER_ORG });
    await rows("update instagram_campaigns set product_ids = $2 where id = $1", [draft.id, [saree, theirs]]);
    await refused("not shown in your store");
    const mug = await addProduct(pg, "Mug");
    await rows("update products set store_visible = false where id = $1", [mug]);
    await rows("update instagram_campaigns set product_ids = $2 where id = $1", [draft.id, [saree, mug]]);
    await refused("not shown in your store");
    await rows("update instagram_campaigns set product_mode = 'ai' where id = $1", [draft.id]);
    await rows("update products set active = false where organization_id = $1", [ORG]);
    await refused("Add a product to your store");
  });

  it("launches two sizes of one product, also when one is sold out", async () => {
    const small = await addProduct(pg, "Tee S", { stock: 0 });
    const large = await addProduct(pg, "Tee L");
    await addSizes(pg, "Tee", [["S", small], ["L", large]]);
    expect(status(await launched({ products: { mode: "pick", ids: [small, large] } }))).toBe("active");
  });
});

describe("changing the state", () => {
  it("pauses, resumes and ends", async () => {
    const { id } = await launched();
    expect(status(await pauseCampaign(admin, ORG, id))).toBe("paused");
    await expect(launchCampaign(admin, ORG, id)).rejects.toThrow("paused");
    const { paused_at } = await row(id);
    await pauseCampaign(admin, ORG, id);
    expect((await row(id)).paused_at).toEqual(paused_at);
    expect(status(await resumeCampaign(admin, ORG, id))).toBe("active");
    expect(status(await resumeCampaign(admin, ORG, id))).toBe("active");
    expect(status(await endCampaign(admin, ORG, id))).toBe("ended");
  });
  it("stops also for comments made before the end when it is ended by hand, not when it ended as planned", async () => {
    const answers = (campaign: Campaign) => pickCampaign([{ ...campaign, launchedAt: later(-1) }], { mediaId: "reel", text: "price", at: new Date(Date.now() - 60_000) }) !== null;
    const running = await launched();
    expect(answers(running)).toBe(true);
    const ended = await endCampaign(admin, ORG, running.id);
    expect([status(ended), ended.pausedAt, answers(ended)]).toEqual(["ended", ended.endsAt, false]);

    const paused = await launched();
    const { pausedAt } = await pauseCampaign(admin, ORG, paused.id);
    expect(await endCampaign(admin, ORG, paused.id)).toMatchObject({ pausedAt });

    const planned = await launched({ endsAt: later(1) });
    await set(planned.id, "ends_at = now() - interval '1 second'");
    const over = await endCampaign(admin, ORG, planned.id);
    expect([status(over), over.pausedAt, answers(over)]).toEqual(["ended", null, true]);
  });


  it("ends a scheduled and a paused campaign", async () => {
    const scheduled = await launched({ startsAt: later(1), endsAt: later(2) });
    expect(status(scheduled)).toBe("scheduled");
    const ended = await endCampaign(admin, ORG, scheduled.id);
    expect(status(ended)).toBe("ended");
    expect(Date.parse(ended.startsAt!)).toBe(Date.parse(scheduled.startsAt!));
    const paused = await launched();
    await pauseCampaign(admin, ORG, paused.id);
    expect(status(await endCampaign(admin, ORG, paused.id))).toBe("ended");
  });

  it("changes nothing after the end or in the archive", async () => {
    const ended = await launched();
    await endCampaign(admin, ORG, ended.id);
    const archived = await launched();
    await archiveCampaign(admin, ORG, archived.id);
    for (const { id } of [ended, archived]) {
      const before = await row(id);
      for (const step of [launchCampaign, pauseCampaign, resumeCampaign, deleteDraft]) await expect(step(admin, ORG, id)).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(save({}, id)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await row(id)).toEqual(before);
    }
    const before = [await row(ended.id), await row(archived.id)];
    await endCampaign(admin, ORG, ended.id);
    await archiveCampaign(admin, ORG, archived.id);
    await expect(endCampaign(admin, ORG, archived.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect([await row(ended.id), await row(archived.id)]).toEqual(before);
    expect(status(await archiveCampaign(admin, ORG, ended.id))).toBe("archived");
  });

  it("asks for a launch before a pause, a resume or an end", async () => {
    const draft = await save();
    for (const step of [pauseCampaign, resumeCampaign, endCampaign]) await expect(step(admin, ORG, draft.id)).rejects.toThrow("not been launched");
  });

  it("archives a campaign that has sends and refuses to delete it", async () => {
    const campaign = await launched();
    await send(campaign, "one");
    await expect(deleteDraft(admin, ORG, campaign.id)).rejects.toThrow("Archive it instead");
    expect(status(await archiveCampaign(admin, ORG, campaign.id))).toBe("archived");
    expect(await rows("select campaign_id from instagram_campaign_sends")).toEqual([{ campaign_id: campaign.id }]);

    const odd = await save();
    await send(odd, "two");
    await expect(deleteDraft(admin, ORG, odd.id)).rejects.toThrow("Archive it instead");
    const draft = await save();
    await deleteDraft(admin, ORG, draft.id);
    expect(await row(draft.id)).toBeUndefined();
  });

  it("says so when someone else was quicker", async () => {
    const { id } = await launched();
    const changed = { code: "CONFLICT", message: "This campaign was changed a moment ago. Load it again." };
    await expect(resumeCampaign(admin, ORG, id)).resolves.toBeTruthy();
    await expect(pauseCampaign(racing(() => endCampaign(admin, ORG, id)), ORG, id)).rejects.toMatchObject({ code: "CONFLICT", message: "This campaign has ended. Create a new one instead." });
    const { paused_at, ends_at } = await row(id);
    expect(paused_at).toEqual(ends_at);
    const other = await launched();
    await expect(saveCampaign(racing(() => archiveCampaign(admin, ORG, other.id)), ORG, USER, input({ name: "Late" }), other.id)).rejects.toMatchObject(changed);
    const draft = await save();
    await expect(deleteDraft(racing(() => launchCampaign(admin, ORG, draft.id)), ORG, draft.id)).rejects.toMatchObject(changed);
    expect(await row(draft.id)).toMatchObject({ name: "Onam sarees" });
  });

  it.each([
    ["paused", pauseCampaign],
    ["ended", endCampaign],
    ["archived", archiveCampaign],
  ] as const)("is %s also when someone else changes it at that moment", async (now, step) => {
    const { id } = await launched();
    const stopped = await step(racing(() => save({ message: "Theirs" }, id)), ORG, id);
    expect([status(stopped), stopped.message]).toEqual([now, "Theirs"]);
  });

  it("launches only the version that was saved", async () => {
    const draft = await save();
    await save({ message: "Theirs" }, draft.id);
    await expect(launchCampaign(admin, ORG, draft.id, draft.updatedAt)).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "changed" } });
    expect(await row(draft.id)).toMatchObject({ launched_at: null });
  });

  it("refuses a start that was changed to a time that has passed", async () => {
    const past = { code: "VALIDATION_ERROR", details: { field: "startsAt" } };
    await expect(save({ startsAt: later(-1) })).rejects.toMatchObject(past);
    const scheduled = await launched({ startsAt: later(2) });
    await expect(save({ startsAt: later(-1) }, scheduled.id)).rejects.toMatchObject(past);
    expect(status(scheduled)).toBe("scheduled");
    expect(status(await save({ startsAt: null }, scheduled.id))).toBe("active");
    // It began a while ago, and its start is sent back as it was.
    const running = await launched({ startsAt: later(1) });
    await set(running.id, "launched_at = now() - interval '3 days', starts_at = now() - interval '1 day'");
    const [{ starts_at }] = await rows<{ starts_at: Date }>("select starts_at from instagram_campaigns where id = $1", [running.id]);
    expect(await save({ startsAt: starts_at.toISOString(), message: "New words" }, running.id)).toMatchObject({ message: "New words" });
  });

  it("creates one draft when the same one is sent twice", async () => {
    const id = "50000000-0000-4000-8000-000000000001";
    expect(await saveCampaign(admin, ORG, USER, input(), undefined, undefined, id)).toMatchObject({ id });
    await expect(saveCampaign(admin, ORG, USER, input(), undefined, undefined, id)).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "changed" } });
    expect(await rows("select id from instagram_campaigns")).toEqual([{ id }]);
  });

  it("finds a draft that was sent before, also when no more campaigns fit", async () => {
    const id = "50000000-0000-4000-8000-000000000001";
    const made = await saveCampaign(admin, ORG, USER, input(), undefined, undefined, id);
    // How the editor knows that nobody touched it.
    expect(made.updatedAt).toBe(made.createdAt);
    expect((await save({ name: "Other" }, id)).updatedAt).not.toBe(made.createdAt);
    for (let count = 1; count < 20; count += 1) await save();
    await expect(saveCampaign(admin, ORG, USER, input(), undefined, undefined, id)).rejects.toMatchObject({ details: { reason: "changed" } });
    // Another id is still one too many.
    await expect(saveCampaign(admin, ORG, USER, input(), undefined, undefined, MISSING)).rejects.toThrow("You already have 20 campaigns");
  });

  it("answers without the products when they cannot be read, and never says what the database said", async () => {
    const { id } = await save();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const broken = failing((table, method) => table === "products" && method === "in");
    const error = await chosenProducts(broken, ORG, [saree]).then(() => null, (cause: Error) => cause);
    expect(error).not.toMatchObject({ code: expect.anything() });
    expect(error!.message).not.toContain("secret");
    expect(await campaignDetail(broken, ORG, id)).toMatchObject({ id, message: "Here it is", chosenProducts: null });
    expect(JSON.stringify(log.mock.calls)).toContain("instagram.chosen_products_not_read");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("does not find another workspace's campaign", async () => {
    const { id } = await save();
    const missing = { code: "RESOURCE_NOT_FOUND" };
    for (const step of Object.values(steps)) {
      await expect(step(admin, OTHER_ORG, id)).rejects.toMatchObject(missing);
      await expect(step(admin, ORG, MISSING)).rejects.toMatchObject(missing);
      await expect(step(admin, ORG, "not-an-id")).rejects.toMatchObject(missing);
    }
    await expect(saveCampaign(admin, OTHER_ORG, USER, input({ products: { mode: "ai" } }), id)).rejects.toMatchObject(missing);
    await expect(overlappingCampaigns(admin, OTHER_ORG, input(), id)).rejects.toMatchObject(missing);
  });
});

describe("overlapping campaigns", () => {
  it("names other running campaigns on the same posts of the same account", async () => {
    const reel = await launched({ name: "Reel", posts: ["reel", "post"] });
    const all = await launched({ name: "All", posts: "all", startsAt: later(1) });
    await save({ name: "Draft" });
    await pauseCampaign(admin, ORG, (await launched({ name: "Paused" })).id);
    await endCampaign(admin, ORG, (await launched({ name: "Ended" })).id);
    const old = await launched({ name: "Old account" });
    const [{ id: oldAccount }] = await rows<{ id: string }>("insert into instagram_connections (organization_id, ig_user_id, status) values ($1, 'old', 'DISCONNECTED') returning id", [ORG]);
    await rows("update instagram_campaigns set connection_id = $2 where id = $1", [old.id, oldAccount]);
    const names = async (posts: "all" | string[], exceptId?: string, org = ORG) => (await overlappingCampaigns(admin, org, input({ posts }), exceptId)).map(({ name }) => name).sort();

    expect(await overlappingCampaigns(admin, ORG, input(), all.id)).toEqual([{ id: reel.id, name: "Reel" }]);
    expect(await names(["post"])).toEqual(["All", "Reel"]);
    expect(await names(["third"])).toEqual(["All"]);
    expect(await names("all")).toEqual(["All", "Reel"]);
    expect(await names("all", old.id)).toEqual([]);
    expect(await names("all", reel.id.toUpperCase())).toEqual(["All"]);
    expect(await names("all", undefined, OTHER_ORG)).toEqual([]);
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    expect(await names("all", undefined, OTHER_ORG)).toEqual([]);
  });
});
