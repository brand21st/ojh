import { afterEach, describe, expect, it, vi } from "vitest";
import { isAiConnectEnabled, isAiConnectOpenForOrg } from "@/modules/ai-connect/flags";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER = "40000000-0000-4000-8000-00000000000b";

describe("AI connector switches", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["unset", undefined, "*", false, false],
    ["on with an empty list", "true", "", false, false],
    ["on for one workspace", "true", ORG.toUpperCase(), true, false],
    ["on for everyone", "true", "*", true, true],
    ["off beats everyone", "false", "*", false, false],
  ])("%s", (_name, enabled, list, org, other) => {
    vi.stubEnv("AI_CONNECT_ENABLED", enabled);
    vi.stubEnv("AI_CONNECT_ORG_ALLOWLIST", list);
    expect(isAiConnectEnabled()).toBe(enabled === "true");
    expect(isAiConnectOpenForOrg(ORG)).toBe(org);
    expect(isAiConnectOpenForOrg(OTHER)).toBe(other);
    expect(isAiConnectOpenForOrg(null)).toBe(false);
  });
});
