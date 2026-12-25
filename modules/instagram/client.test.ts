import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InstagramError,
  authorizeUrl,
  exchangeCode,
  getAccount,
  getCustomer,
  refreshToken,
  sendCards,
  sendText,
  subscribe,
  unsubscribe,
} from "@/modules/instagram/client";

const TOKEN = "IGAA-private-token";
const SECRET = "private-app-secret";
const IG = "17841405793187218";
const PERSON = { igsid: "1254477777772919" };
const SENT = { recipient_id: PERSON.igsid, message_id: "mid-1" };
const CARD = { title: "Blue saree", subtitle: "₹1,499", imageUrl: "https://img.test/a.jpg", url: "https://www.postbus.in/ig/a" };

const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockImplementationOnce(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
const refuse = (error: Record<string, unknown>, status = 400) => reply({ error: { message: "from Meta", ...error } }, status);
const call = (index = 0) => {
  const [url, init] = fetchMock.mock.calls[index];
  return { url: String(url), init: init!, headers: new Headers(init!.headers), body: init!.body };
};
const sentBody = () => JSON.parse(String(call().body));
async function failure(run: Promise<unknown>): Promise<InstagramError> {
  const error = await run.then(() => null, (reason) => reason);
  expect(error).toBeInstanceOf(InstagramError);
  return error;
}
const send = (text = "Hello") => sendText(TOKEN, IG, PERSON, text);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("INSTAGRAM_APP_ID", "990602627938098");
  vi.stubEnv("INSTAGRAM_APP_SECRET", SECRET);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("connecting", () => {
  it("builds the login address", () => {
    const url = new URL(authorizeUrl("org.nonce"));
    expect(url.origin + url.pathname).toBe("https://www.instagram.com/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "990602627938098",
      redirect_uri: expect.stringMatching(/^https?:\/\/[^/]+\/api\/instagram\/callback$/),
      response_type: "code",
      scope: "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_manage_insights",
      state: "org.nonce",
    });
  });

  it("refuses to start without the app id and secret", async () => {
    vi.stubEnv("INSTAGRAM_APP_ID", "");
    vi.stubEnv("INSTAGRAM_APP_SECRET", "");
    expect(() => authorizeUrl("s")).toThrow(/not configured/);
    await expect(exchangeCode("abc")).rejects.toThrow(/not configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("strips #_ from the code and trades it twice", async () => {
    reply({ data: [{ access_token: "short", user_id: "1020", permissions: "instagram_business_basic,instagram_business_manage_messages" }] });
    reply({ access_token: TOKEN, token_type: "bearer", expires_in: 5183944 });
    const result = await exchangeCode("abc#_");
    expect(result).toEqual({
      token: TOKEN,
      expiresIn: 5183944,
      appScopedId: "1020",
      permissions: ["instagram_business_basic", "instagram_business_manage_messages"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(call(0).url).toBe("https://api.instagram.com/oauth/access_token");
    expect(call(0).init.method).toBe("POST");
    expect(Object.fromEntries(call(0).body as URLSearchParams)).toEqual({
      client_id: "990602627938098",
      client_secret: SECRET,
      grant_type: "authorization_code",
      redirect_uri: new URL(authorizeUrl("s")).searchParams.get("redirect_uri"),
      code: "abc",
    });
    const second = new URL(call(1).url);
    expect(second.origin + second.pathname).toBe("https://graph.instagram.com/access_token");
    expect(Object.fromEntries(second.searchParams)).toEqual({
      grant_type: "ig_exchange_token",
      client_secret: SECRET,
      access_token: "short",
    });
  });

  it("reads the token answer with and without a data array", async () => {
    const short = { access_token: "short", user_id: "1020", permissions: ["instagram_business_basic"] };
    for (const answer of [{ data: [short] }, short]) {
      reply(answer);
      reply({ access_token: TOKEN, expires_in: 5183944 });
      expect(await exchangeCode("abc")).toMatchObject({ appScopedId: "1020", permissions: ["instagram_business_basic"] });
    }
  });

  it("keeps every digit of an id sent as a number", async () => {
    reply(`{"access_token":"short","user_id": ${IG},"permissions":""}`);
    reply({ access_token: TOKEN, expires_in: 5183944 });
    expect(await exchangeCode("abc")).toMatchObject({ appScopedId: IG, permissions: [] });
    reply(`{"user_id":${IG},"username":"shop","account_type":"Business"}`);
    expect((await getAccount(TOKEN)).igUserId).toBe(IG);
  });

  it("reports a used code as rejected", async () => {
    reply({ error_type: "OAuthException", code: 400, error_message: "Matching code was not found or was already used" }, 400);
    expect(await failure(exchangeCode("abc"))).toMatchObject({ kind: "rejected", code: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renews a token", async () => {
    reply({ access_token: "new", token_type: "bearer", expires_in: 5183944 });
    expect(await refreshToken(TOKEN)).toEqual({ token: "new", expiresIn: 5183944 });
    const url = new URL(call().url);
    expect(url.origin + url.pathname).toBe("https://graph.instagram.com/refresh_access_token");
    expect(Object.fromEntries(url.searchParams)).toEqual({ grant_type: "ig_refresh_token", access_token: TOKEN });
  });

  it.each([{ data: [{ user_id: IG, username: "shop", account_type: "Media_Creator" }] }, { user_id: IG, username: "shop", account_type: "MEDIA_CREATOR" }])(
    "reads the account",
    async (answer) => {
      reply(answer);
      expect(await getAccount(TOKEN)).toEqual({ igUserId: IG, username: "shop", accountType: "MEDIA_CREATOR" });
      expect(call().url).toBe("https://graph.instagram.com/v27.0/me?fields=user_id,username,account_type");
      expect(call().headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  );

  it("reads a customer whose name is not set", async () => {
    reply({ username: "asha", name: null });
    expect(await getCustomer(TOKEN, PERSON.igsid)).toEqual({ username: "asha", name: null });
    reply({});
    expect(await getCustomer(TOKEN, PERSON.igsid)).toEqual({ username: null, name: null });
    expect(call().url).toBe(`https://graph.instagram.com/v27.0/${PERSON.igsid}?fields=username,name`);
  });

  it("turns events on and off for the account", async () => {
    reply({ success: true });
    reply({ success: true });
    await subscribe(TOKEN, IG);
    await unsubscribe(TOKEN, IG);
    const base = `https://graph.instagram.com/v27.0/${IG}/subscribed_apps`;
    expect(call(0)).toMatchObject({
      url: `${base}?subscribed_fields=messages,message_echoes,messaging_postbacks,comments`,
      init: { method: "POST" },
    });
    expect(call(1)).toMatchObject({ url: base, init: { method: "DELETE" } });
    for (const index of [0, 1]) expect(call(index).headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("does not take an unclear subscribe answer as done", async () => {
    reply({ success: false });
    expect(await failure(subscribe(TOKEN, IG))).toMatchObject({ kind: "temporary" });
  });
});

describe("sending", () => {
  it("sends the token in the header, never in the message URL", async () => {
    reply(SENT);
    expect(await send()).toEqual({ messageId: "mid-1" });
    const { url, init, headers } = call();
    expect(url).toBe(`https://graph.instagram.com/v27.0/${IG}/messages`);
    expect(url).not.toContain("access_token");
    expect(init.method).toBe("POST");
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("content-type")).toBe("application/json");
    expect(sentBody()).toEqual({ recipient: { id: PERSON.igsid }, message: { text: "Hello" } });
  });

  it("answers a comment by its id", async () => {
    reply(SENT);
    await sendText(TOKEN, IG, { commentId: "c-1" }, "Hello");
    expect(sentBody().recipient).toEqual({ comment_id: "c-1" });
  });

  it("counts text in bytes and refuses long text without sending it", async () => {
    const malayalam = "ക".repeat(333);
    reply(SENT);
    await send(`${malayalam}a`);
    expect(sentBody().message.text).toBe(`${malayalam}a`);
    for (const text of [`${malayalam}ab`, "a".repeat(1001), "", "  "]) {
      expect(await failure(send(text))).toMatchObject({ kind: "rejected", code: null });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("builds one generic template with a Buy now web_url button per card", async () => {
    reply(SENT);
    const second = { title: "Red saree", subtitle: "", imageUrl: null, url: "https://www.postbus.in/ig/b" };
    expect(await sendCards(TOKEN, IG, PERSON.igsid, [CARD, second])).toEqual({ messageId: "mid-1" });
    const body = sentBody();
    expect(body.recipient).toEqual({ id: PERSON.igsid });
    expect(body.message.attachment.type).toBe("template");
    expect(body.message.attachment.payload.template_type).toBe("generic");
    expect(body.message.attachment.payload.elements).toEqual([
      { title: "Blue saree", subtitle: "₹1,499", image_url: CARD.imageUrl, buttons: [{ type: "web_url", title: "Buy now", url: CARD.url }] },
      { title: "Red saree", buttons: [{ type: "web_url", title: "Buy now", url: second.url }] },
    ]);
  });

  it("shortens long titles and subtitles to 80 characters without breaking a letter", async () => {
    reply(SENT);
    const letter = "ക്ഷി";
    const family = "👨‍👩‍👧";
    await sendCards(TOKEN, IG, PERSON.igsid, [
      { ...CARD, title: "a".repeat(80), subtitle: "a".repeat(81) },
      { ...CARD, title: letter.repeat(30), subtitle: `${"a".repeat(75)}${family}${family}` },
    ]);
    const [first, second] = sentBody().message.attachment.payload.elements;
    expect(first).toMatchObject({ title: "a".repeat(80), subtitle: `${"a".repeat(79)}…` });
    expect(second.title).toBe(`${letter.repeat(Math.floor(79 / letter.length))}…`);
    expect(second.subtitle).toBe(`${"a".repeat(75)}…`);
  });

  it("refuses no cards and more than 5 cards without sending", async () => {
    for (const count of [0, 6]) {
      expect(await failure(sendCards(TOKEN, IG, PERSON.igsid, Array(count).fill(CARD)))).toMatchObject({ kind: "rejected" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("errors", () => {
  it.each([[190, "auth"], [4, "rate_limit"], [613, "rate_limit"], [10, "window"], [2, "temporary"], [100, "rejected"]])(
    "maps Meta code %i to %s",
    async (code, kind) => {
      refuse({ code });
      // Code 2 is temporary only where repeating is safe; the next table has it for a send.
      expect(await failure(code === 2 ? getAccount(TOKEN) : send())).toMatchObject({ kind, code });
    }
  );

  // Meta, Messenger Platform "Common Error Codes": 10/2534022 and 10/2018278 read
  // "This message is sent outside of allowed window."
  it.each([
    [10, 2534022, "window"],
    [10, 2018278, "window"],
    [10, 2018300, "rejected"], // another app controls the chat
    [10, 1893063, "rejected"], // the account is restricted from sending
    [200, 2534041, "auth"], // the owner withdrew access to messages
    [200, 1545041, "rejected"], // this person is not available
    [551, 1545041, "rejected"], // this person blocked the shop
    [1, 1357046, "unknown"], // Meta says the message may have been sent anyway
    [1, undefined, "unknown"],
    [2, undefined, "unknown"], // Meta does not say the message was not sent
    [9999, undefined, "unknown"], // a code we do not know
    [80002, undefined, "rate_limit"],
    [80006, undefined, "rate_limit"],
  ])("maps a refused send %i/%s to %s", async (code, error_subcode, kind) => {
    refuse({ code, error_subcode });
    expect(await failure(send())).toMatchObject({ kind, code });
  });

  it.each([
    [10, undefined, "auth"], // reads have no window: the permission is gone
    [10, 9053, "rejected"],
    [230, undefined, "rejected"], // no consent for one customer must not disconnect the shop
    [1, undefined, "temporary"],
    [-1, undefined, "temporary"],
  ])("maps a refused read %i/%s to %s", async (code, error_subcode, kind) => {
    refuse({ code, error_subcode });
    expect(await failure(getCustomer(TOKEN, PERSON.igsid))).toMatchObject({ kind, code });
  });

  it.each([
    [429, "unknown", "rate_limit"],
    [401, "unknown", "auth"],
    [403, "unknown", "rejected"],
    [408, "unknown", "temporary"],
    [502, "unknown", "temporary"],
    [200, "unknown", "temporary"],
  ])("maps HTTP %i without a readable answer to %s for a send and %s for a read", async (status, sendKind, readKind) => {
    reply("<html>", status);
    expect(await failure(send())).toMatchObject({ kind: sendKind, code: null });
    reply("<html>", status);
    expect(await failure(getAccount(TOKEN))).toMatchObject({ kind: readKind, code: null });
  });

  it("follows Meta's own temporary flag for other codes", async () => {
    refuse({ code: 9999, is_transient: true });
    expect(await failure(getAccount(TOKEN))).toMatchObject({ kind: "temporary", code: 9999 });
    refuse({ code: 9999, is_transient: true });
    expect(await failure(send())).toMatchObject({ kind: "unknown", code: 9999 });
  });

  it("treats a send that fails with HTTP 500 as unknown unless Meta names a refusal", async () => {
    refuse({ code: 9999 }, 500);
    expect(await failure(send())).toMatchObject({ kind: "unknown" });
    refuse({}, 400);
    expect(await failure(send())).toMatchObject({ kind: "unknown", code: null });
    refuse({ code: 100 }, 500);
    expect(await failure(send())).toMatchObject({ kind: "rejected" });
  });

  it("reports code 2 on cards as unknown and on subscribe and token calls as temporary", async () => {
    refuse({ code: 2 }, 500);
    expect(await failure(sendCards(TOKEN, IG, PERSON.igsid, [CARD]))).toMatchObject({ kind: "unknown", code: 2 });
    for (const run of [() => subscribe(TOKEN, IG), () => refreshToken(TOKEN), () => exchangeCode("abc")]) {
      refuse({ code: 2 }, 500);
      expect(await failure(run())).toMatchObject({ kind: "temporary", code: 2 });
    }
  });

  it("reports a send with no message id as unknown", async () => {
    reply({ recipient_id: PERSON.igsid });
    expect(await failure(send())).toMatchObject({ kind: "unknown" });
  });

  it.each([
    ["exchangeCode", () => exchangeCode("abc")],
    ["refreshToken", () => refreshToken(TOKEN)],
    ["getAccount", () => getAccount(TOKEN)],
  ])("reports an answer missing its values as temporary: %s", async (_name, run) => {
    reply({});
    expect(await failure(run())).toMatchObject({ kind: "temporary" });
  });

  // Ends like the real 10-second limit does, but at once.
  const timeOut = () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("timed out", "TimeoutError")));
    fetchMock.mockImplementation(async (_url, init) => {
      init?.signal?.throwIfAborted();
      return new Response("{}");
    });
    return timeout;
  };

  it("reports a timeout during a send as unknown", async () => {
    const timeout = timeOut();
    expect(await failure(send())).toMatchObject({ kind: "unknown", code: null });
    expect(await failure(sendCards(TOKEN, IG, PERSON.igsid, [CARD]))).toMatchObject({ kind: "unknown" });
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports a timeout during a read as temporary", async () => {
    timeOut();
    for (const run of [() => getAccount(TOKEN), () => refreshToken(TOKEN), () => exchangeCode("abc"), () => subscribe(TOKEN, IG)]) {
      expect(await failure(run())).toMatchObject({ kind: "temporary", code: null });
    }
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("reports a connection lost while reading the answer to a send as unknown", async () => {
    const broken = new ReadableStream({ start: (controller) => controller.error(new TypeError("terminated")) });
    fetchMock.mockResolvedValueOnce(new Response(broken));
    expect(await failure(send())).toMatchObject({ kind: "unknown" });
  });

  it("never shows a token, secret, address or message text", async () => {
    const leak = `${TOKEN} ${SECRET} https://graph.instagram.com/x?access_token=${TOKEN} Private words`;
    const runs = [() => send("Private words"), () => refreshToken(TOKEN), () => exchangeCode("abc"), () => getAccount(TOKEN)];
    for (const run of runs) {
      refuse({ code: 190, message: leak, error_user_msg: leak });
      const refused = await failure(run());
      fetchMock.mockRejectedValueOnce(new TypeError(leak));
      const dropped = await failure(run());
      for (const error of [refused, dropped]) {
        const shown = `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;
        for (const secret of [TOKEN, SECRET, "access_token", "https://", "Private words"]) expect(shown).not.toContain(secret);
      }
    }
  });
});
