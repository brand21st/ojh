import { describe, expect, it } from "vitest";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { normalizePageContent, publishProblem } from "@/modules/storefront/pages/content";
import { blankPage, landingPage, readyMadePage } from "@/modules/storefront/pages/ready-made";

const store = { storeName: "Tekiom", description: null, city: null, state: null, categories: [] as string[] };
const about = (patch: Partial<typeof store> | { description?: string; city?: string; state?: string }) =>
  (readyMadePage("about", { ...store, ...patch }).sections[0] as LayoutSection<"rich_text">).settings.body;

describe("readyMadePage", () => {
  it("writes About from everything it knows", () => {
    const page = readyMadePage("about", { ...store, city: "Kochi", state: "Kerala", categories: ["Mugs", "Lamps", "Clocks", "Vases"] });
    expect(page).toMatchObject({ title: "About us", showInFooter: true, noindex: false, sections: [{ type: "rich_text", visible: true }] });
    expect(page.sections).toHaveLength(1);
    expect((page.sections[0] as LayoutSection<"rich_text">).settings).toEqual({
      title: "",
      body: "Tekiom is an online store based in Kochi, Kerala. We sell Mugs, Lamps and Clocks.",
    });
  });

  it.each([
    [{}, "Tekiom is an online store."],
    [{ description: " ", city: " ", categories: [" "] }, "Tekiom is an online store."],
    [{ city: "Kochi" }, "Tekiom is an online store based in Kochi."],
    [{ state: "Kerala" }, "Tekiom is an online store based in Kerala."],
    [{ categories: ["Mugs"] }, "Tekiom is an online store. We sell Mugs."],
    [{ categories: ["Mugs", "Lamps"] }, "Tekiom is an online store. We sell Mugs and Lamps."],
    [{ description: "Handmade in small batches" }, "Handmade in small batches. Tekiom is an online store."],
    [{ description: "Handmade with love!" }, "Handmade with love! Tekiom is an online store."],
  ])("leaves out what it does not know: %o", (patch, expected) => {
    expect(about(patch)).toBe(expected);
  });

  it("gives Contact one live contact section", () => {
    const page = readyMadePage("contact", store);
    expect(page).toMatchObject({ title: "Contact us", showInFooter: true });
    expect(page.sections).toMatchObject([{ type: "contact_details", settings: { body: "", showWhatsapp: true, showPhone: true, showEmail: true, showAddress: true } }]);
  });

  it("gives FAQ the automatic answers and no written questions", () => {
    const page = readyMadePage("faq", store);
    expect(page).toMatchObject({ title: "Questions and answers", showInFooter: true });
    expect(page.sections).toMatchObject([{ type: "faq", settings: { items: [], autoDelivery: true, autoPayment: true, autoTracking: true, autoReturns: true } }]);
  });
});

const CATEGORY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

it("starts a landing page with a hero, trust badges, a collection and questions", () => {
  const page = landingPage("Onam sale", CATEGORY);
  expect(page).toMatchObject({ title: "Onam sale", showInFooter: false });
  expect(page.sections).toMatchObject([
    { type: "hero", settings: { style: "split", title: "Onam sale" } },
    { type: "trust_badges" },
    { type: "collection", settings: { categoryId: CATEGORY } },
    { type: "faq" },
  ]);
  expect(landingPage("Sale", null).sections[2]).toMatchObject({ type: "collection", settings: { categoryId: null } });
});

it("starts a blank page with one empty text block", () => {
  const page = blankPage("Size guide");
  expect(page).toMatchObject({ title: "Size guide", showInFooter: false });
  expect(page.sections).toMatchObject([{ type: "rich_text", settings: { title: "", body: "" } }]);
});

it("makes pages that save unchanged and can be published", () => {
  for (const page of [readyMadePage("about", store), readyMadePage("contact", store), readyMadePage("faq", store), landingPage("Sale", CATEGORY), blankPage("Blank")]) {
    expect(normalizePageContent(page)).toEqual(page);
    expect(publishProblem(page)).toBeNull();
  }
});
