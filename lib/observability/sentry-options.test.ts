import { describe, expect, it } from "vitest";
import {
  dropExtensionErrors,
  isLocalBrowser,
  isLocalServer,
  isShopifyEmbeddedPath,
  TRACES_SAMPLE_RATE,
} from "@/lib/observability/sentry-options";

// Sentry lists frames oldest first, so the last one is where the error was thrown.
const event = (...filenames: Array<string | undefined>) => ({
  exception: { values: [{ stacktrace: { frames: filenames.map((filename) => ({ filename })) } }] },
});

describe("TRACES_SAMPLE_RATE", () => {
  it("keeps a month of traffic inside the 5M span allowance", () => {
    const spansPerDayUnsampled = 1_700_000;
    expect(TRACES_SAMPLE_RATE).toBeGreaterThan(0);
    expect(spansPerDayUnsampled * 31 * TRACES_SAMPLE_RATE).toBeLessThan(5_000_000);
  });
});

describe("dropExtensionErrors", () => {
  it.each([
    [["app:///executors/200.js", "app:///executors/200.js"]],
    [["node_modules/posthog-js/dist/module.mjs", "app:///frame_ant/frame_ant.js"]],
    [["chrome-extension://abcdef/content.js"]],
    [["moz-extension://abcdef/content.js"]],
    [["safari-web-extension://abcdef/content.js"]],
  ])("drops an error thrown by an extension: %j", (files) => {
    expect(dropExtensionErrors(event(...files))).toBeNull();
  });

  it.each([
    [["app:///_next/static/chunks/abc.js"]],
    [["app:///v1/checkout.js"]],
    [["app:///_next/static/chunks/executors/200.js"]],
    // The extension only called into our code, and our code threw.
    [["app:///frame_ant/frame_ant.js", "app:///_next/static/chunks/abc.js"]],
    [[undefined]],
    [[]],
  ])("keeps every other error: %j", (files) => {
    const input = event(...files);
    expect(dropExtensionErrors(input)).toBe(input);
  });

  it("keeps an error that has no stack trace", () => {
    const input = { exception: { values: [{}] } };
    expect(dropExtensionErrors(input)).toBe(input);
    expect(dropExtensionErrors({})).toEqual({});
  });
});

describe("isLocalBrowser", () => {
  it.each(["localhost", "127.0.0.1", "[::1]", "kala.localhost"])("is local on %s", (hostname) => {
    expect(isLocalBrowser(hostname, "production")).toBe(true);
  });

  it.each(["www.postbus.in", "priya.postbus.in", "postbus.vachat.in", "localhost.example.com"])(
    "reports from %s",
    (hostname) => {
      expect(isLocalBrowser(hostname, "production")).toBe(false);
    }
  );

  it("is local under next dev on any address", () => {
    expect(isLocalBrowser("192.168.1.20", "development")).toBe(true);
  });
});

describe("isLocalServer", () => {
  it("reports from the live Linux server", () => {
    expect(isLocalServer("production", "linux")).toBe(false);
  });

  it("reports when the platform is unknown, as on the edge runtime", () => {
    expect(isLocalServer("production", undefined)).toBe(false);
  });

  it("is local under next dev", () => {
    expect(isLocalServer("development", "linux")).toBe(true);
  });

  it.each(["win32", "darwin"])("is local for a production build run on %s", (platform) => {
    expect(isLocalServer("production", platform)).toBe(true);
  });
});

describe("isShopifyEmbeddedPath", () => {
  it("matches the embedded app and nothing that only looks like it", () => {
    expect(isShopifyEmbeddedPath("/shopify")).toBe(true);
    expect(isShopifyEmbeddedPath("/shopify/orders")).toBe(true);
    expect(isShopifyEmbeddedPath("/shopify-app")).toBe(false);
    expect(isShopifyEmbeddedPath("/dashboard/integrations/shopify")).toBe(false);
  });
});
