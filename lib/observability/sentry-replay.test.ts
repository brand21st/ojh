// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Session recordings must not carry search words or phone numbers held in addresses. */
type Plugin = { eventProcessor: (event: unknown) => unknown };
type Options = {
  integrations: Array<{ name: string; processEvent?: (event: unknown) => unknown }>;
  replaysSessionSampleRate: number;
};

const sentry = vi.hoisted(() => ({
  init: [] as unknown[],
  replayOptions: undefined as undefined | { beforeAddRecordingEvent?: (event: unknown) => unknown },
  recorder: undefined as undefined | { plugins?: unknown[] },
}));
vi.mock("@sentry/nextjs", () => ({
  init: (options: unknown) => void sentry.init.push(options),
  replayIntegration: (options: never) => {
    sentry.replayOptions = options;
    return { name: "Replay", _recordingOptions: sentry.recorder };
  },
  captureRouterTransitionStart: () => undefined,
}));

const PHONE = "9876543210";
const ORIGIN = "https://www.postbus.in";

async function load(path = "/dashboard/orders"): Promise<Options> {
  window.location.href = ORIGIN + path;
  vi.resetModules();
  sentry.init.length = 0;
  await import("@/instrumentation-client");
  return sentry.init[0] as Options;
}

const screen = (event: unknown) =>
  (sentry.recorder?.plugins as Plugin[]).reduce((current, plugin) => plugin.eventProcessor(current), event);

describe("session recordings", () => {
  beforeEach(() => {
    sentry.recorder = {};
  });

  it("cuts the query from the page address", async () => {
    await load();
    expect(screen({ type: 4, data: { href: `${ORIGIN}/dashboard/orders?q=${PHONE}#top`, width: 1 } })).toEqual({
      type: 4,
      data: { href: `${ORIGIN}/dashboard/orders`, width: 1 },
    });
  });

  it("cleans links in the first picture of the page and keeps stylesheets", async () => {
    await load();
    const link = (href: string) => ({ type: 2, tagName: "a", attributes: { href, class: "x" }, childNodes: [] });
    const css = { type: 2, tagName: "link", attributes: { rel: "stylesheet", href: "https://cdn.test/a.css?v=1" }, childNodes: [] };
    const page = (children: unknown[]) => ({
      type: 2,
      data: { node: { type: 0, childNodes: [{ type: 2, tagName: "body", attributes: {}, childNodes: children }] } },
    });
    expect(
      screen(
        page([
          link(`${ORIGIN}/dashboard/orders?q=${PHONE}`),
          link(`https://wa.me/91${PHONE}?text=hi`),
          link(`tel:+91${PHONE}`),
          link("#menu"),
          css,
          { type: 2, tagName: "form", attributes: { action: `/track?phone=${PHONE}` }, childNodes: [] },
        ])
      )
    ).toEqual(
      page([
        link(`${ORIGIN}/dashboard/orders`),
        link("https://wa.me"),
        link("tel:"),
        link("#menu"),
        css,
        { type: 2, tagName: "form", attributes: { action: "/track" }, childNodes: [] },
      ])
    );
  });

  it("cleans links added or changed later", async () => {
    await load();
    const changes = (href: string, next: string) => ({
      type: 3,
      data: {
        source: 0,
        adds: [{ parentId: 1, nextId: null, node: { type: 2, tagName: "a", attributes: { href }, childNodes: [] } }],
        attributes: [{ id: 5, attributes: { href: next, class: null } }],
      },
    });
    expect(screen(changes(`tel:${PHONE}`, `${ORIGIN}/a?q=${PHONE}`))).toEqual(changes("tel:", `${ORIGIN}/a`));
    const scroll = { type: 3, data: { source: 3, id: 1, x: 0, y: 9 } };
    expect(screen(structuredClone(scroll))).toEqual(scroll);
  });

  it("cuts the query from page changes, requests and clicks on the timeline", async () => {
    await load();
    const step = (query: string) => ({
      type: 5,
      data: {
        tag: "performanceSpan",
        payload: {
          op: "navigation.push",
          description: `${ORIGIN}/b${query}`,
          data: { previous: `/a${query}`, url: `${ORIGIN}/c${query}`, statusCode: 200 },
        },
      },
    });
    expect(sentry.replayOptions?.beforeAddRecordingEvent?.(step(`?q=${PHONE}`))).toEqual(step(""));
  });

  it("cuts the query from the summary sent with a recording", async () => {
    const { integrations } = await load();
    const summary = (query: string) => ({
      type: "replay_event",
      request: { url: `${ORIGIN}/a${query}` },
      urls: [`${ORIGIN}/a${query}`, `/b${query}`],
      segment_names: [`/a${query}`],
    });
    const clean = (event: unknown) =>
      integrations.reduce((current, integration) => integration.processEvent?.(current) ?? current, event);
    expect(clean(summary(`?q=${PHONE}`))).toEqual(summary(""));
  });

  it("records nothing when the cleaning cannot be attached", async () => {
    sentry.recorder = undefined;
    expect((await load()).integrations).toEqual([]);
  });

  it("still records nothing inside Shopify", async () => {
    const options = await load("/shopify/orders");
    expect(options.integrations).toEqual([]);
    expect(options.replaysSessionSampleRate).toBe(0);
  });
});
