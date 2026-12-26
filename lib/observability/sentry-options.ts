import type { init } from "@sentry/nextjs";

/**
 * Share of requests that send performance data. The free plan allows 5M spans a month and
 * full tracing used 5M in three days. Errors are not sampled: every one is still sent.
 */
export const TRACES_SAMPLE_RATE = 0.05;

/**
 * Scripts injected by browser extensions. Sentry rewrites `chrome-extension://<id>/x.js` to
 * `app:///x.js`, so extensions seen in our reports are listed by path.
 */
const EXTENSION_SCRIPT = /^(?:[a-z-]+-extension:\/\/|app:\/\/\/(?:executors\/\d+|frame_ant\/frame_ant)\.js)/;

type ErrorEvent = {
  exception?: {
    values?: Array<{ stacktrace?: { frames?: Array<{ filename?: string }> } }>;
  };
};

/** Drops an error only when the extension's own script threw it, not when it merely called our code. */
export function dropExtensionErrors<T extends ErrorEvent>(event: T): T | null {
  const thrownByExtension = event.exception?.values?.some((value) =>
    EXTENSION_SCRIPT.test(value.stacktrace?.frames?.at(-1)?.filename ?? "")
  );
  return thrownByExtension ? null : event;
}

export function isShopifyEmbeddedPath(pathname: string): boolean {
  return pathname === "/shopify" || pathname.startsWith("/shopify/");
}

export function isLocalBrowser(hostname: string, nodeEnv: string | undefined): boolean {
  return (
    nodeEnv === "development" ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]"
  );
}

/**
 * The live server also calls itself on 127.0.0.1 (cron), so the address cannot tell local from
 * live. Live runs on Linux; a production build on Windows or macOS is someone testing.
 * An unknown platform still reports, so a mistake here cannot silence the live site.
 */
export function isLocalServer(nodeEnv: string | undefined, platform: string | undefined): boolean {
  return nodeEnv === "development" || platform === "win32" || platform === "darwin";
}

/**
 * Sentry is outside India and must not receive customer data. An option left out here is ON by
 * default, so every one that can carry customer data is set. Database lookups put phone numbers
 * and emails in the address, which is why queries are off too.
 */
export const SENTRY_DATA_COLLECTION = {
  httpBodies: [],
  urlQueryParams: false,
  cookies: false,
  // Every other header is sent as "[Filtered]": the referring page and the proxy headers carry queries and IP addresses.
  httpHeaders: { allow: ["user-agent", "content-type", "content-length"] },
  userInfo: false,
  stackFrameVariables: false,
  databaseQueryData: false,
  genAI: { inputs: false, outputs: false },
} satisfies NonNullable<Parameters<typeof init>[0]>["dataCollection"];

type EventWithAddresses = {
  request?: { url?: string };
  contexts?: Record<string, Record<string, unknown> | undefined>;
  breadcrumbs?: Array<{ data?: Record<string, unknown> }>;
};

export function withoutQuery(address: string): string {
  return address.replace(/[?#][\s\S]*$/, "");
}

export function dropQuery(record: Record<string, unknown> | undefined, keys: string[]) {
  for (const key of keys) {
    const value = record?.[key];
    if (record && typeof value === "string") record[key] = withoutQuery(value);
  }
}

/** Calls to Instagram carry the number of a customer or comment in the path: /v27.0/<number>. */
function hideInstagramIds(record: Record<string, unknown> | undefined) {
  for (const [key, value] of Object.entries(record ?? {})) {
    if (record && typeof value === "string") record[key] = value.replace(/(\/v\d+\.\d+\/)\d+/g, "$1:id");
  }
}

/** Removes the query from the addresses that `urlQueryParams` does not cover, and Instagram numbers. */
export function dropUrlQueries<T extends EventWithAddresses>(event: T): T {
  dropQuery(event.request, ["url"]);
  dropQuery(event.contexts?.nextjs, ["request_path"]);
  for (const breadcrumb of event.breadcrumbs ?? []) {
    dropQuery(breadcrumb.data, ["url", "from", "to"]);
    hideInstagramIds(breadcrumb.data);
  }
  return event;
}

/** The same for traces: Next.js records these addresses itself, outside Sentry's settings. */
export function dropSpanQueries<T extends { name?: string; attributes?: Record<string, unknown> }>(span: T): T {
  dropQuery(span, ["name"]);
  dropQuery(span.attributes, ["http.target", "http.url", "next.span_name", "sentry.segment.name"]);
  hideInstagramIds(span);
  hideInstagramIds(span.attributes);
  return span;
}
