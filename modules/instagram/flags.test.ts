import { afterEach, describe, expect, it, vi } from "vitest";
import { isInstagramEnabled, isInstagramOpenForOrg } from "@/modules/instagram/flags";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER = "40000000-0000-4000-8000-00000000000b";

describe("Instagram switches", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["unset", undefined, "*", false, false],
    ["on with an empty list", "true", "", false, false],
    ["on for one workspace", "true", ORG.toUpperCase(), true, false],
    ["on for everyone", "true", "*", true, true],
    ["off beats everyone", "false", "*", false, false],
  ])("%s", (_name, enabled, list, org, other) => {
    vi.stubEnv("INSTAGRAM_ENABLED", enabled);
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", list);
    expect(isInstagramEnabled()).toBe(enabled === "true");
    expect(isInstagramOpenForOrg(ORG)).toBe(org);
    expect(isInstagramOpenForOrg(OTHER)).toBe(other);
    expect(isInstagramOpenForOrg(null)).toBe(false);
  });
});
