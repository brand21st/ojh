import { afterEach, describe, expect, it } from "vitest";
import { onboardingEnabledFor, onboardingFlagOn } from "@/modules/onboarding/flag";

const ORG = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  delete process.env.ONBOARDING_V2_ENABLED;
  delete process.env.ONBOARDING_V2_ORG_ALLOWLIST;
});

describe("onboardingEnabledFor", () => {
  it("is off when the flag is unset", () => {
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = "*";
    expect(onboardingEnabledFor(ORG)).toBe(false);
    expect(onboardingFlagOn()).toBe(false);
  });

  it("is off when enabled but the allowlist is empty", () => {
    process.env.ONBOARDING_V2_ENABLED = "true";
    expect(onboardingEnabledFor(ORG)).toBe(false);
  });

  it("is on for a listed org id", () => {
    process.env.ONBOARDING_V2_ENABLED = "true";
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = `aaa, ${ORG.toUpperCase()}`;
    expect(onboardingEnabledFor(ORG)).toBe(true);
    expect(onboardingEnabledFor("22222222-2222-4222-8222-222222222222")).toBe(false);
  });

  it("is on for every org with * or all", () => {
    process.env.ONBOARDING_V2_ENABLED = "true";
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = "*";
    expect(onboardingEnabledFor(ORG)).toBe(true);
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = "all";
    expect(onboardingEnabledFor(ORG)).toBe(true);
  });

  it("is off for a missing org", () => {
    process.env.ONBOARDING_V2_ENABLED = "true";
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = "*";
    expect(onboardingEnabledFor(null)).toBe(false);
    expect(onboardingEnabledFor(undefined)).toBe(false);
  });
});

describe("onboardingScope", () => {
  it("is empty when off, all for *, else the listed ids", async () => {
    const { onboardingScope } = await import("@/modules/onboarding/flag");
    expect(onboardingScope()).toEqual([]);
    process.env.ONBOARDING_V2_ENABLED = "true";
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = "*";
    expect(onboardingScope()).toBe("all");
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = "A, b";
    expect(onboardingScope()).toEqual(["a", "b"]);
  });
});
