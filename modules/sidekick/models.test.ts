import { afterEach, describe, expect, it, vi } from "vitest";
import { sidekickModels } from "@/modules/sidekick/models";

afterEach(() => vi.unstubAllEnvs());

describe("sidekickModels", () => {
  it("has a main and a backup model by default", () => {
    vi.stubEnv("SIDEKICK_MODEL", "");
    vi.stubEnv("SIDEKICK_FALLBACK_MODEL", "");
    expect(sidekickModels()).toEqual(["openai/gpt-5.4-mini", "openai/gpt-4.1-mini"]);
  });

  it("uses the env values", () => {
    vi.stubEnv("SIDEKICK_MODEL", " openai/gpt-4.1 ");
    vi.stubEnv("SIDEKICK_FALLBACK_MODEL", "openai/gpt-4o-mini");
    expect(sidekickModels()).toEqual(["openai/gpt-4.1", "openai/gpt-4o-mini"]);
  });

  it("ignores a value that is not a chat model", () => {
    vi.stubEnv("SIDEKICK_MODEL", "openai/whisper-1");
    vi.stubEnv("SIDEKICK_FALLBACK_MODEL", "nonsense");
    expect(sidekickModels()).toEqual(["openai/gpt-5.4-mini", "openai/gpt-4.1-mini"]);
  });
});
