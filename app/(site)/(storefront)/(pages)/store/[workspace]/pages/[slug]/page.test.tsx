import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { makeSection } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import type { PageContent } from "@/modules/storefront/pages/content";
import { getPublicStorePage } from "@/modules/storefront/pages/public";
import StoreWebsitePage, { generateMetadata } from "./page";

vi.mock("@/modules/storefront/pages/public", () => ({ getPublicStorePage: vi.fn() }));
vi.mock("@/modules/storefront/public", () => ({ publicStoreClient: () => ({}) }));
vi.mock("@/modules/storefront/host-server", () => ({
  storeRequestBasePath: async () => "/store/kala",
  storeCanonicalUrl: (workspace: string, path = "") => `https://shop.example/store/${workspace}${path}`,
}));
vi.mock("@/components/storefront/store-app", () => ({ StoreApp: () => null }));

const params = { params: Promise.resolve({ workspace: "Kala", slug: "about" }) };
const load = vi.mocked(getPublicStorePage);
function found(over: Partial<PageContent> = {}, logoUrl: string | null = null) {
  const content: PageContent = { title: "About us", sections: [makeSection("rich_text", "text", { body: "We make lamps." })], seoTitle: "", seoDescription: "", showInFooter: true, noindex: false, ...over };
  load.mockResolvedValue({ store: { ...marketplaceFixture, storeName: "Kala Ghar", logoUrl, facts: null }, content, kind: "about" });
}
beforeEach(() => void load.mockReset());

it("describes the page to search engines and link previews", async () => {
  found({}, "https://cdn.example/logo.png");
  const image = { images: [{ url: "https://cdn.example/logo.png" }] };
  expect(await generateMetadata(params)).toMatchObject({
    title: "About us · Kala Ghar",
    description: "We make lamps.",
    alternates: { canonical: "https://shop.example/store/kala/pages/about" },
    openGraph: { title: "About us · Kala Ghar", description: "We make lamps.", url: "https://shop.example/store/kala/pages/about", ...image },
    twitter: { card: "summary_large_image" },
  });
  expect(load.mock.calls[0].slice(1)).toEqual(["kala", "about"]);
  expect(await generateMetadata(params)).not.toHaveProperty("robots");
});

it("keeps PostBus's own description and image away from a page without them", async () => {
  found({ sections: [makeSection("contact_details", "contact")], noindex: true });
  expect(await generateMetadata(params)).toMatchObject({ description: null, openGraph: { images: undefined }, twitter: { card: "summary", images: undefined }, robots: { index: false } });
});

it("escapes </script> in a title", async () => {
  found({ title: "</script><script>alert(1)</script>" });
  const html = renderToStaticMarkup((await StoreWebsitePage(params)) as ReactElement);
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  expect(JSON.parse(/>(\{.*\})</.exec(html)![1])).toMatchObject({ "@type": "AboutPage", name: "</script><script>alert(1)</script>" });
});

it("is a 404 only when the page does not exist; any other fault is an error", async () => {
  const missing = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };
  load.mockRejectedValue(new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Page not found."));
  await expect(generateMetadata(params)).rejects.toMatchObject(missing);
  await expect(StoreWebsitePage(params)).rejects.toMatchObject(missing);
  const fault = new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not load the page. Try again.");
  load.mockRejectedValue(fault);
  await expect(generateMetadata(params)).rejects.toBe(fault);
  await expect(StoreWebsitePage(params)).rejects.toBe(fault);
});
