/**
 * Share of requests that send performance data. The free plan allows 5M spans a month and
 * full tracing used 5M in three days. Errors are not sampled: every one is still sent.
 */
export const TRACES_SAMPLE_RATE = 0.05;

/**
 * Request bodies hold customers' messages, addresses and passwords, and Sentry attaches them unless this list is
 * empty. A stack frame's variables can hold the same text; they are only read when `includeLocalVariables` is on.
 */
export const DATA_COLLECTION = { httpBodies: [], stackFrameVariables: false };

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
