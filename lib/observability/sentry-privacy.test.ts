import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Customer data must not reach Sentry. The real config files are loaded with a stand-in `init`,
 * then their options run in the real SDK with a transport that keeps everything in memory.
 */
type Options = Record<string, unknown> & {
  dataCollection?: Record<string, unknown>;
  beforeSend?: (event: never, hint: never) => unknown;
  beforeSendSpan?: (span: never) => unknown;
};

const captured = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("@sentry/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/nextjs")>()),
  init: (options: unknown) => void captured.options.push(options),
  // Only the browser build has it.
  replayIntegration: () => ({ name: "Replay" }),
  captureRouterTransitionStart: () => undefined,
}));

async function optionsOf(load: () => Promise<unknown>): Promise<Options> {
  captured.options.length = 0;
  await load();
  expect(captured.options).toHaveLength(1);
  return captured.options[0] as Options;
}

// Not written where it is used: an error carries the source lines around it.
const DB_PHONE = "LEAK-DBPHONE";
const INSTAGRAM_PERSON = "1784100000000002";

const CONFIGS = [
  ["server", () => import("@/sentry.server.config")],
  ["edge", () => import("@/sentry.edge.config")],
  ["browser", () => import("@/instrumentation-client")],
] as const;

// The first import of the SDK is slow on a cold disk.
vi.setConfig({ testTimeout: 60_000 });

describe.each(CONFIGS)("%s config", (_name, load) => {
  it("collects no bodies, queries, cookies, IP addresses or variables", async () => {
    vi.resetModules();
    const { dataCollection } = await optionsOf(load);
    expect(dataCollection).toMatchObject({
      httpBodies: [],
      urlQueryParams: false,
      cookies: false,
      userInfo: false,
      stackFrameVariables: false,
    });
  });

  it("removes the query from addresses Sentry does not filter itself", async () => {
    vi.resetModules();
    const { beforeSend } = await optionsOf(load);
    const sent = beforeSend?.(
      {
        request: { url: "https://www.postbus.in/dashboard/orders?q=9876543210" },
        contexts: { nextjs: { request_path: "/api/v1/orders?q=9876543210" } },
        breadcrumbs: [
          { category: "navigation", data: { from: "/a?q=9876543210", to: "/b?q=9876543210#top" } },
          { category: "fetch", data: { url: "/api/v1/orders?q=9876543210", status_code: 500 } },
        ],
      } as never,
      {} as never
    );
    expect(sent).toEqual({
      request: { url: "https://www.postbus.in/dashboard/orders" },
      contexts: { nextjs: { request_path: "/api/v1/orders" } },
      breadcrumbs: [
        { category: "navigation", data: { from: "/a", to: "/b" } },
        { category: "fetch", data: { url: "/api/v1/orders", status_code: 500 } },
      ],
    });
  });
});

describe.each(CONFIGS)("%s traces", (_name, load) => {
  it("removes the query from the addresses Next.js records itself", async () => {
    vi.resetModules();
    const { beforeSendSpan } = await optionsOf(load);
    const span = {
      name: "fetch GET https://db.test/rest/v1/customers?phone=eq.9876543210",
      attributes: {
        "http.target": "/dashboard/orders?q=9876543210",
        "http.url": "https://db.test/rest/v1/customers?phone=eq.9876543210",
        "next.span_name": "fetch GET https://db.test/rest/v1/customers?phone=eq.9876543210",
        "sentry.segment.name": "GET /dashboard/orders?q=9876543210",
        "http.response.status_code": 200,
      },
    };
    expect(beforeSendSpan?.(span as never)).toEqual({
      name: "fetch GET https://db.test/rest/v1/customers",
      attributes: {
        "http.target": "/dashboard/orders",
        "http.url": "https://db.test/rest/v1/customers",
        "next.span_name": "fetch GET https://db.test/rest/v1/customers",
        "sentry.segment.name": "GET /dashboard/orders",
        "http.response.status_code": 200,
      },
    });
  });
});

describe.each(CONFIGS)("%s Instagram calls", (_name, load) => {
  it("hides the number of the customer or comment in the address", async () => {
    vi.resetModules();
    const { beforeSend, beforeSendSpan } = await optionsOf(load);
    const url = "https://graph.instagram.com/v27.0/1784100000000001/replies";
    const hidden = "https://graph.instagram.com/v27.0/:id/replies";
    expect(beforeSend?.({ breadcrumbs: [{ category: "fetch", data: { url } }] } as never, {} as never)).toEqual({
      breadcrumbs: [{ category: "fetch", data: { url: hidden } }],
    });
    expect(
      beforeSendSpan?.({
        name: `POST ${url}`,
        attributes: { "url.full": url, "url.path": "/v27.0/1784100000000001/replies", "http.response.status_code": 200 },
      } as never)
    ).toEqual({
      name: `POST ${hidden}`,
      attributes: { "url.full": hidden, "url.path": "/v27.0/:id/replies", "http.response.status_code": 200 },
    });
  });
});

describe("what the server sends", () => {
  let sent = "";
  const close: Array<() => void> = [];

  beforeAll(async () => {
    vi.resetModules();
    const options = await optionsOf(CONFIGS[0][1]);
    const Sentry = await vi.importActual<typeof import("@sentry/nextjs")>("@sentry/nextjs");
    const envelopes: unknown[] = [];
    Sentry.init({
      ...options,
      enabled: true,
      tracesSampleRate: 1,
      transport: (transportOptions: Parameters<typeof Sentry.createTransport>[0]) =>
        Sentry.createTransport(transportOptions, async (request) => {
          envelopes.push(typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body));
          return { statusCode: 200 };
        }),
    } as Parameters<typeof Sentry.init>[0]);

    const listen = async (handler: http.RequestListener) => {
      const server = http.createServer(handler);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      close.push(() => server.close());
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    // Stands in for the database, which is searched by address.
    const database = await listen((_request, response) => response.end("[]"));
    const app = await listen(async (request, response) => {
      // Sentry copies the body from "data" listeners, which is how Next.js reads it.
      await new Promise((resolve) => request.on("data", () => undefined).on("end", resolve));
      await (await fetch(`${database}/rest/v1/customers?phone=eq.${DB_PHONE}`)).text();
      await (await fetch(`${database}/v27.0/${INSTAGRAM_PERSON}?fields=name`)).text();
      Sentry.captureException(new Error("probe-error"));
      response.end("ok");
    });

    await new Promise<void>((resolve, reject) => {
      const request = http.request(
        `${app}/api/v1/orders?q=LEAK-QUERY`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "probe-agent",
            cookie: "buyer=LEAK-COOKIE",
            referer: "https://www.postbus.in/dashboard/orders?q=LEAK-REFERER",
            "x-forwarded-for": "203.0.113.77",
          },
        },
        (response) => response.resume().on("end", resolve)
      );
      request.on("error", reject);
      request.end(JSON.stringify({ name: "LEAK-BODY", phone: "9876543210" }));
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await Sentry.flush(5000);
    sent = envelopes.join("\n");
  }, 60_000);

  afterAll(() => close.forEach((stop) => stop()));

  it("still sends the error and the trace", () => {
    expect(sent).toContain("probe-error");
    expect(sent).toMatch(/"type":"(transaction|span)"/);
    expect(sent).toContain("/api/v1/orders");
    expect(sent).toContain("probe-agent");
  });

  it.each([
    ["request body", "LEAK-BODY"],
    ["phone in the body", "9876543210"],
    ["page query", "LEAK-QUERY"],
    ["database lookup", DB_PHONE],
    ["Instagram number of a customer", INSTAGRAM_PERSON],
    ["cookie", "LEAK-COOKIE"],
    ["referring page query", "LEAK-REFERER"],
    ["IP address", "203.0.113.77"],
  ])("leaves out the %s", (_what, value) => {
    expect(sent).not.toContain(value);
  });
});
