import { describe, expect, it } from "vitest";
import { CORE_HELP_SLUGS, getHelpPage, helpForPrompt, loadHelp, searchHelp } from "@/modules/sidekick/help";

describe("sidekick help base", () => {
  it("has the core pages, and every page is a marked draft", async () => {
    const pages = await loadHelp();
    const slugs = pages.map((page) => page.slug);
    for (const core of CORE_HELP_SLUGS) expect(slugs).toContain(core);
    for (const page of pages) {
      if (!(CORE_HELP_SLUGS as readonly string[]).includes(page.slug)) expect(page.covers, page.slug).not.toBe("");
      expect(page.title).not.toBe("");
      const firstLine = page.body
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith("#"));
      expect(firstLine).toBe("> DRAFT — needs PostBus team review");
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

  it("ignores stop-words: an error-code question ranks order-errors first", async () => {
    const hits = await searchHelp("what does INVALID_BARCODE mean");
    expect(hits[0]?.slug).toBe("order-errors");
  });

  it("answers a natural-language recharge question with wallet-and-plan first", async () => {
    const hits = await searchHelp("how do I recharge my wallet");
    expect(hits[0]?.slug).toBe("wallet-and-plan");
  });

  it("matches whole words, not fragments", async () => {
    // "pin" must not count inside "pincode" or "shipping".
    const hits = await searchHelp("pin");
    expect(hits.length).toBeGreaterThan(0);
    const pages = await loadHelp();
    for (const hit of hits) {
      const body = pages.find((page) => page.slug === hit.slug)?.body.toLowerCase() ?? "";
      expect(body).toMatch(/\bpin\b/);
    }
  });

  it("returns nothing for an empty or unmatched query", async () => {
    expect(await searchHelp("   ")).toEqual([]);
    expect(await searchHelp("zzqxv")).toEqual([]);
  });

  it("helpForPrompt sends core pages whole and only an index of the rest", async () => {
    const prompt = await helpForPrompt();
    for (const page of await loadHelp()) {
      expect(prompt).toContain(page.title);
      if ((CORE_HELP_SLUGS as readonly string[]).includes(page.slug)) expect(prompt).toContain(page.body);
      else {
        expect(prompt).toContain(`- ${page.slug}: ${page.title}`);
        expect(prompt).not.toContain(page.body);
      }
    }
    expect(prompt.split(/\s+/).length).toBeLessThan(3_200);
  });

  it("getHelpPage returns a page by slug, or null", async () => {
    expect((await getHelpPage("order-errors"))?.title).toBeTruthy();
    expect(await getHelpPage("no-such-page")).toBeNull();
  });
});
