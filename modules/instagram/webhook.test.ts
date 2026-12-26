import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin, hasAdminClient: () => true }));

import { GET, POST } from "@/app/api/webhooks/instagram/route";
import { parseJson } from "@/modules/instagram/client";
import { parseEvents, verifySignature } from "@/modules/instagram/webhook";

const IG = "17841405793187218";
const CUSTOMER = "1254477777772919";
const SECRET = "private-app-secret";
const AT = 1_766_600_000_123;
const at = new Date(AT);

const sign = (raw: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const body = (...entry: unknown[]) => ({ object: "instagram", entry });
const dm = (content: object, from = CUSTOMER, to = IG) =>
  body({ id: IG, time: AT + 50, messaging: [{ sender: { id: from }, recipient: { id: to }, timestamp: AT, ...content }] });
const message = (content: object) => dm({ message: { mid: "m1", ...content } });
const comment = { from: { id: CUSTOMER, username: "asha" }, text: "Price?", media: { id: "media-1", media_product_type: "REELS" } };

beforeEach(() => {
  mocks.admin.mockReset();
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_APP_SECRET", SECRET);
  vi.stubEnv("INSTAGRAM_VERIFY_TOKEN", "meatyhamhock");
});

describe("the webhook address", () => {
  const challenge = (token: string, mode = "subscribe") =>
    GET(new NextRequest(`https://x.test/api/webhooks/instagram?hub.mode=${mode}&hub.challenge=1158201444&hub.verify_token=${token}`));
  const post = (raw: string, signature?: string) =>
    POST(new NextRequest("https://x.test/api/webhooks/instagram", { method: "POST", body: raw, headers: signature ? { "x-hub-signature-256": signature } : {} }));

  it("answers the challenge only for the right verify token", async () => {
    const right = await challenge("meatyhamhock");
    expect([right.status, await right.text()]).toEqual([200, "1158201444"]);
    expect((await challenge("wrong")).status).toBe(403);
    expect((await challenge("meatyhamhock", "other")).status).toBe(403);
    vi.stubEnv("INSTAGRAM_VERIFY_TOKEN", "");
    expect((await challenge("")).status).toBe(403);
  });

  it("refuses a bad signature and saves nothing", async () => {
    const raw = JSON.stringify(message({ text: "Hi" }));
    expect((await post(raw, sign(raw, "another-secret"))).status).toBe(401);
    expect((await post(raw)).status).toBe(401);
    expect((await post(`${raw} `, sign(raw))).status).toBe(401);
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("does not exist while Instagram is off", async () => {
    vi.stubEnv("INSTAGRAM_ENABLED", "false");
    const raw = "{}";
    expect([(await challenge("meatyhamhock")).status, (await post(raw, sign(raw))).status]).toEqual([404, 404]);
  });

  it("asks Meta to send again when the server has no secret", async () => {
    vi.stubEnv("INSTAGRAM_APP_SECRET", "");
    expect((await post("{}", sign("{}", ""))).status).toBe(503);
  });
});

it("never accepts a signature made with an empty secret", () => {
  expect(verifySignature("{}", sign("{}", ""), "")).toBe(false);
  expect(verifySignature("{}", sign("{}"), SECRET)).toBe(true);
});

describe("reading events", () => {
  it("reads text, media, story replies and story mentions", () => {
    const base = { key: `${IG}:message:m1`, igUserId: IG, at, kind: "message", igsid: CUSTOMER, mid: "m1", text: null, media: null, story: null, mention: false, mentionUrl: null };
    const attachments = (type: string, url = "https://cdn.test/x") => ({ attachments: [{ type, payload: { url } }] });
    expect(parseEvents(message({ text: "Price?" }))).toEqual([{ ...base, text: "Price?" }]);
    expect(parseEvents(message(attachments("image")))).toEqual([{ ...base, media: "photo" }]);
    expect(parseEvents(message(attachments("audio")))).toEqual([{ ...base, media: "voice" }]);
    expect(parseEvents(message(attachments("ig_reel")))).toEqual([{ ...base, media: "other" }]);
    expect(parseEvents(message({ is_unsupported: true }))).toEqual([{ ...base, media: "other" }]);
    expect(parseEvents(message({ text: "Nice", reply_to: { story: { id: "story-1", url: "https://cdn.test/s" } } }))).toEqual([
      { ...base, text: "Nice", story: { id: "story-1" } },
    ]);
    expect(parseEvents(message(attachments("story_mention")))).toEqual([{ ...base, mention: true, mentionUrl: "https://cdn.test/x" }]);
    for (const url of ["http://cdn.test/x", "javascript:alert(1)", "", null]) {
      expect(parseEvents(message(attachments("story_mention", url as string)))).toEqual([{ ...base, mention: true }]);
    }
  });

  it("reads echoes, unsent messages and button taps", () => {
    const echo = dm({ message: { mid: "m2", text: "Yes", is_echo: true } }, IG, CUSTOMER);
    expect(parseEvents(echo)).toEqual([{ key: `${IG}:echo:m2`, igUserId: IG, at, kind: "echo", igsid: CUSTOMER, mid: "m2", text: "Yes" }]);
    expect(parseEvents(message({ is_deleted: true }))).toEqual([
      { key: `${IG}:deleted:m1`, igUserId: IG, at, kind: "deleted", igsid: CUSTOMER, mid: "m1" },
    ]);
    expect(parseEvents(dm({ message: { mid: "m2", is_echo: true, is_deleted: true } }, IG, CUSTOMER))).toMatchObject([{ kind: "deleted", igsid: CUSTOMER }]);
    expect(parseEvents(dm({ postback: { mid: "m3", title: "Track my order", payload: "x" } }))).toEqual([
      { key: `${IG}:postback:m3`, igUserId: IG, at, kind: "postback", igsid: CUSTOMER, mid: "m3", title: "Track my order" },
    ]);
  });

  it("reads comments from entry.changes and from entry.field", () => {
    const event = {
      key: `${IG}:comment:c1`, igUserId: IG, at: new Date(1_766_600_000_000), kind: "comment", commentId: "c1", mediaId: "media-1", originalMediaId: null,
      from: { id: CUSTOMER, username: "asha" }, text: "Price?", parentId: null,
    };
    // Meta gives this time in seconds in some examples and in milliseconds in others.
    const seconds = { id: IG, time: 1_766_600_000 };
    expect(parseEvents(body({ ...seconds, changes: [{ field: "comments", value: { ...comment, comment_id: "c1", parent_id: "c0" } }] }))).toEqual([
      { ...event, parentId: "c0" },
    ]);
    expect(parseEvents(body({ ...seconds, time: 1_766_600_000_000, field: "comments", value: { ...comment, id: "c1" } }))).toEqual([event]);
    // A boosted copy names its post. A long number would lose digits.
    const boosted = JSON.stringify(body({ ...seconds, field: "comments", value: { ...comment, id: "c1", media: { id: "copy", original_media_id: "DIGITS" } } }));
    expect(parseEvents(parseJson(boosted.replace('"DIGITS"', "17900000000000012345")))).toEqual([{ ...event, mediaId: "copy", originalMediaId: "17900000000000012345" }]);
  });

  it("skips tests to self, unknown kinds, notices without a message, and the account's own comments", () => {
    const own = { ...comment, id: "c1", from: { id: IG, username: "demoshop" } };
    expect(
      [
        message({ text: "Hi", is_self: true }),
        dm({ read: { mid: "m1" } }),
        dm({ reaction: { mid: "m1", action: "react" } }),
        dm({ message: { admin_text: "Ready to buy" } }),
        body({ id: IG, time: AT, field: "comments", value: own }),
        body({ id: IG, time: AT, field: "live_comments", value: { ...comment, id: "c1" } }),
        { object: "page", entry: message({ text: "Hi" }).entry },
        null, [], "x", { object: "instagram" }, body(null, { id: IG, messaging: [null, { sender: null }] }),
      ].flatMap(parseEvents)
    ).toEqual([]);
  });

  it("reads every event in a batch and never dates one in the future", () => {
    const batch = body(...message({ text: "one" }).entry, ...dm({ timestamp: Date.now() + 9e9, message: { mid: "m9", text: "two" } }).entry);
    const events = parseEvents(batch);
    expect(events.map((event) => event.key)).toEqual([`${IG}:message:m1`, `${IG}:message:m9`]);
    expect(events[1].at.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("drops characters the database refuses", () => {
    expect(parseEvents(message({ text: "a\u0000b\ud83d" }))).toMatchObject([{ text: "ab\ufffd" }]);
  });
});
