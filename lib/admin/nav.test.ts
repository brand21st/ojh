import { afterEach, describe, expect, it, vi } from "vitest";
import { adminFeatures } from "@/lib/admin/features";
import { adminNav, visibleAdminNav } from "@/lib/admin/nav";

const SUPPORT = "/admin/support-tickets";

afterEach(() => vi.unstubAllEnvs());

describe("visibleAdminNav", () => {
  it("hides Support tickets while Sidekick is off", () => {
    const hrefs = visibleAdminNav({ sidekick: false }).map((item) => item.href);
    expect(hrefs).not.toContain(SUPPORT);
    expect(hrefs).toHaveLength(adminNav.length - 1);
  });

  it("hides Support tickets until the flags are known", () => {
    expect(visibleAdminNav(undefined).map((item) => item.href)).not.toContain(SUPPORT);
  });

  it("shows Support tickets when Sidekick is on", () => {
    expect(visibleAdminNav({ sidekick: true })).toEqual(adminNav);
  });
});

describe("adminFeatures", () => {
  it("mirrors SIDEKICK_ENABLED", () => {
    vi.stubEnv("SIDEKICK_ENABLED", "true");
    expect(adminFeatures()).toEqual({ sidekick: true });
    vi.stubEnv("SIDEKICK_ENABLED", "false");
    expect(adminFeatures()).toEqual({ sidekick: false });
  });
});
