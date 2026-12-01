import { describe, expect, it } from "vitest";
import { helpForPrompt, loadHelp, searchHelp } from "@/modules/sidekick/help";

describe("sidekick help base", () => {
  it("loads four pages", async () => {
    const pages = await loadHelp();
    expect(pages.map((page) => page.slug).sort()).toEqual([
      "getting-started",
      "india-post-booking",
      "order-errors",
      "wallet-and-plan",
    ]);
    for (const page of pages) {
      expect(page.title).not.toBe("");
      expect(page.body).toContain("DRAFT — needs PostBus team review");
    }
  });

  it('searchHelp("pincode") ranks order-errors first', async () => {
    const hits = await searchHelp("pincode");
    expect(hits[0]?.slug).toBe("order-errors");
    expect(hits.length).toBeLessThanOrEqual(3);
    expect(hits[0]?.excerpt.toLowerCase()).toContain("pincode");
  });

  it('searchHelp("recharge") returns wallet-and-plan', async () => {
    const hits = await searchHelp("recharge");
    expect(hits.map((hit) => hit.slug)).toContain("wallet-and-plan");
  });

  it("returns nothing for an empty or unmatched query", async () => {
    expect(await searchHelp("   ")).toEqual([]);
    expect(await searchHelp("zzqxv")).toEqual([]);
  });

  it("helpForPrompt joins every page under its title", async () => {
    const prompt = await helpForPrompt();
    for (const page of await loadHelp()) expect(prompt).toContain(page.title);
    expect(prompt.split(/\s+/).length).toBeLessThan(2_700);
  });
});
