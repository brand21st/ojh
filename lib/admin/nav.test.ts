import { afterEach, describe, expect, it, vi } from "vitest";
import { adminFeatures } from "@/lib/admin/features";
import { adminNav, visibleAdminNav } from "@/lib/admin/nav";

const SUPPORT = "/admin/support-tickets";

afterEach(() => vi.unstubAllEnvs());

describe("visibleAdminNav", () => {
  it("hides Support tickets while Sidekick is off", () => {
    const hrefs = visibleAdminNav({ sidekick: false, onboarding: true }).map((item) => item.href);
    expect(hrefs).not.toContain(SUPPORT);
    expect(hrefs).toHaveLength(adminNav.length - 1);
  });

  it("hides Support tickets until the flags are known", () => {
    expect(visibleAdminNav(undefined).map((item) => item.href)).not.toContain(SUPPORT);
  });

  it("shows Support tickets when Sidekick is on", () => {
    expect(visibleAdminNav({ sidekick: true, onboarding: true })).toEqual(adminNav);
  });
});

describe("adminFeatures", () => {
  it("mirrors SIDEKICK_ENABLED", () => {
    vi.stubEnv("SIDEKICK_ENABLED", "true");
    expect(adminFeatures()).toMatchObject({ sidekick: true });
    vi.stubEnv("SIDEKICK_ENABLED", "false");
    expect(adminFeatures()).toMatchObject({ sidekick: false });
  });
});

describe("onboarding nav", () => {
  it("shows Onboarding only while ONBOARDING_V2_ENABLED is on", () => {
    expect(visibleAdminNav({ sidekick: true, onboarding: false }).map((i) => i.href)).not.toContain("/admin/onboarding");
    expect(visibleAdminNav({ sidekick: true, onboarding: true }).map((i) => i.href)).toContain("/admin/onboarding");
    vi.stubEnv("ONBOARDING_V2_ENABLED", "true");
    expect(adminFeatures().onboarding).toBe(true);
    vi.stubEnv("ONBOARDING_V2_ENABLED", "");
    expect(adminFeatures().onboarding).toBe(false);
  });
});
