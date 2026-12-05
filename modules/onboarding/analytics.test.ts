import { afterEach, describe, expect, it, vi } from "vitest";
import { captureOnboardingAnalytics } from "@/modules/onboarding/analytics";

const fetchMock = vi.fn(async () => new Response("{}"));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockClear();
});

function enable() {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "phc_test");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "https://eu.i.posthog.com/");
  vi.stubGlobal("fetch", fetchMock);
}

describe("captureOnboardingAnalytics", () => {
  it("posts one event to the PostHog capture API in production", async () => {
    enable();
    await captureOnboardingAnalytics({ distinctId: "org:1", event: "onboarding_activated", properties: { progress: 100 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://eu.i.posthog.com/capture/");
    expect(JSON.parse(String(init.body))).toEqual({
      api_key: "phc_test",
      event: "onboarding_activated",
      distinct_id: "org:1",
      properties: { progress: 100 },
    });
  });

  it("does nothing without a token or outside production", async () => {
    enable();
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "");
    await captureOnboardingAnalytics({ distinctId: "org:1", event: "x", properties: {} });
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "phc_test");
    vi.stubEnv("NODE_ENV", "development");
    await captureOnboardingAnalytics({ distinctId: "org:1", event: "x", properties: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws when PostHog is down", async () => {
    enable();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(
      captureOnboardingAnalytics({ distinctId: "org:1", event: "x", properties: {} })
    ).resolves.toBeUndefined();
  });
});
