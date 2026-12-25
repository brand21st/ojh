import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { safeDashboardHref } from "@/components/sidekick/message-list";
import { sidekickSystemPrompt } from "@/modules/sidekick/prompt";
import { SIDEKICK_PAGES, pagesForPrompt } from "@/modules/sidekick/pages";

const SETTINGS_TABS = ["printing", "shipping", "policies", "members", "roles"];

describe("Sidekick page links", () => {
  it.each(SIDEKICK_PAGES.map((page) => [page.link]))("%s is a real dashboard page", (link) => {
    const [pathname, query] = link.split("?");
    const file = path.join(process.cwd(), "app/(site)", pathname, "page.tsx");
    expect(existsSync(file)).toBe(true);
    if (query) expect(SETTINGS_TABS).toContain(new URLSearchParams(query).get("tab"));
  });

  it("every link is clickable in the panel", () => {
    for (const page of SIDEKICK_PAGES) expect(safeDashboardHref(page.link)).toBe(page.link);
  });

  it("links are unique", () => {
    const links = SIDEKICK_PAGES.map((page) => page.link);
    expect(new Set(links).size).toBe(links.length);
  });

  it("the system prompt lists the pages and requires linking them", () => {
    const prompt = sidekickSystemPrompt({
      today: "2026-12-02",
      tenant: { userId: "u", organizationId: "o", role: "OWNER", permissions: [] } as never,
      help: "",
    });
    expect(prompt).toContain(pagesForPrompt());
    expect(prompt).toContain("[Wallet](/dashboard/wallet)");
    expect(prompt).toContain("Always link the page or setting");
    expect(prompt).toContain("use get_waiting_orders");
  });
});
