/**
 * The home page markup of a store that has no website pages. The store comes from the dashboard preview builder, so
 * this covers what is rendered, not what the live server loads: pages/public.pg.test.ts pins that payload.
 * The snapshot was taken before pages existed.
 * Changed once, for the plain-spot fixes of 2026-12-25. A new difference means a change reaches stores that did not
 * ask for it.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyOrganizationPolicies } from "@/modules/vachat/policies";
import type { CoverRecord } from "@/modules/storefront/cover-model";
import { normalizeStorefrontFooterConfig } from "@/modules/storefront/footer";
import { makeSection, normalizeStoreLayout, type StoreLayout } from "@/modules/storefront/layout/schema";
import { buildStorefrontPreview, type StorefrontPreviewSettings } from "@/modules/storefront/preview";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import type { ProductRecord } from "@/types/api";
import { StoreApp } from "./store-app";

const NOW = new Date("2026-12-24T06:00:00.000Z");
const LAMPS = "11111111-1111-4111-8111-000000000001";
const SWEETS = "11111111-1111-4111-8111-000000000002";
const id = (n: number) => `22222222-2222-4222-8222-00000000000${n}`;

const cover: CoverRecord = {
  id: "cover-1", name: null, imageUrl: "/cover.jpg", imagePath: "cover.jpg", mobileImageUrl: null, mobileImagePath: null,
  title: "Festival lamps", subtitle: "Made by hand", hook: null, description: null, ctaLabel: "Shop lamps", ctaHref: "/store/kala/category/lamps", offerBadge: null, discountPercent: null,
  coverType: "homepage_hero", status: "PUBLISHED", textPosition: "left", overlayStrength: 40, textColor: "#ffffff",
  desktopFocal: { x: 50, y: 50 }, mobileFocal: { x: 50, y: 50 }, luminance: null, startsAt: null, endsAt: null,
  sourceAssetId: null, aiAssetId: null, festival: null, preset: null, sortOrder: 0, enabled: true,
};

const product = (n: number, name: string, over: Partial<ProductRecord> = {}): ProductRecord => ({
  id: id(n), name, sku: `SKU-${n}`, publicSlug: `product-${n}`, price: 100 * n, weightGrams: 200, active: true, prepaidEnabled: true, codEnabled: true,
  codAdvancePercent: 0, onHand: 5, reserved: 0, optionValues: {}, variantPosition: 0, imageUrls: [`/p${n}.jpg`], categoryIds: [LAMPS], createdAt: "2026-01-01T00:00:00.000Z", ...over,
});
const products = [
  product(1, "Brass lamp"),
  product(2, "Clay lamp", { compareAtPrice: 250 }),
  product(3, "Wall lamp", { bestSeller: true, codAdvancePercent: 20 }),
  product(4, "Milk sweets", { categoryIds: [SWEETS], bestSeller: true, imageUrls: [] }),
  product(5, "Coconut sweets", { categoryIds: [SWEETS], onHand: 0, codEnabled: false }),
];

const settings: StorefrontPreviewSettings = {
  storeName: "Kala Ghar", logoUrl: "/logo.png", accentColor: "#9f1239", seoTitle: null, seoDescription: "Lamps and sweets from Kochi",
  featuredProductIds: [id(2), id(1)], slides: [cover], workspace: "kala", whatsappPhone: "9876543210",
  // Saved before the footer had a switch for pages.
  footer: normalizeStorefrontFooterConfig({ social: { items: { instagram: { enabled: true, url: "https://instagram.com/kala" } } } }),
  footerSources: {
    organization: { name: "Kala Traders", phone: "9876543210", line1: "12 Temple Road", line2: null, city: "Kochi", state: "Kerala", pincode: "682001" },
    email: "hello@kala.example",
    payments: { prepaid: true, cod: true, partial: true },
    policies: { ...emptyOrganizationPolicies(), shippingPolicyBody: "Ships in 2 days.", returnsBody: "7 day returns." },
  },
};

const layout = normalizeStoreLayout({
  themeId: "classic",
  tokens: { accent: "#0f766e", mobileNav: true },
  header: {
    announcement: { enabled: true, text: "Free delivery this week", href: "/shipping" },
    menu: [
      { label: "Lamps", kind: "category", value: LAMPS },
      { label: "Returns", kind: "policy", value: "returns" },
      { label: "Offer", kind: "section", value: "promo" },
      { label: "Blog", kind: "url", value: "https://kala.example/blog" },
    ],
  },
  whatsappButton: { enabled: true },
  sections: [
    makeSection("hero", "hero", { style: "split", title: "Light up your home" }),
    makeSection("profile_tabs", "tabs"),
    makeSection("trust_badges", "trust"),
    makeSection("category_grid", "categories", { style: "rows" }),
    // The home page shows the store-wide list, whatever this section carries.
    makeSection("featured_products", "featured", { display: "grid", productIds: [id(5)] }),
    makeSection("collection", "collection", { title: "", categoryId: SWEETS }),
    makeSection("promo_banner", "promo", { body: "This week only", ctaLabel: "See lamps", ctaHref: "/category/lamps" }),
    makeSection("video_shopping", "videos", { videos: [{ url: "https://youtu.be/aaaaaaaaaaa", caption: "How it is made", productIds: [id(3)] }] }),
    makeSection("bundles", "bundles"),
    makeSection("best_sellers", "best"),
    makeSection("testimonials", "testimonials", { items: [{ name: "Asha", quote: "Lovely lamps", rating: 5, location: "Kochi" }] }),
    makeSection("rich_text", "text", { title: "Our story", body: "We make lamps." }),
    makeSection("countdown", "countdown", { endsAt: "2027-01-01T00:00:00.000Z" }),
    makeSection("catalog", "catalog"),
  ],
});

function home(published: StoreLayout | null) {
  const store = buildStorefrontPreview({
    settings,
    products,
    categories: [
      { id: LAMPS, name: "Lamps", slug: "lamps", active: true, imageUrl: "/lamps.jpg" },
      { id: SWEETS, name: "Sweets", slug: "sweets", active: true },
    ],
    bundles: [{ id: "set", name: "Gift set", pricingMode: "PERCENT", priceValue: 10, published: true, sortOrder: 0, items: [{ productId: id(1), quantity: 1 }, { productId: id(4), quantity: 2 }] }],
    drafts: { layout: published },
    now: NOW,
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <StoreApp workspace="kala" basePath="/store/kala" initialStore={store} />
    </QueryClientProvider>
  );
  expect(html).toContain("Kala Ghar. All rights reserved.");
  // Only the builder's preview reads this mark.
  return html.replaceAll(' data-opens-here=""', "").replaceAll("><", ">\n<");
}

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => void vi.useRealTimers());

it("is unchanged without a published design", () => {
  expect(home(null)).toMatchSnapshot();
});

it("is unchanged with a published design", () => {
  expect(home(layout)).toMatchSnapshot();
});

it("the intro shows a featured product's photo again when the product is also in the list", () => {
  const [lamp, bowl, tray] = ["lamp", "bowl", "tray"].map((name) => ({ ...marketplaceFixture.products.items[1], id: name, name, imageUrls: [`/${name}.jpg`] }));
  const pictures = (items: typeof marketplaceFixture.products.items) => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <StoreApp workspace="demo" basePath="/store/demo" initialStore={{ ...marketplaceFixture, workspace: "demo", products: { ...marketplaceFixture.products, items, featured: [lamp], bestSellers: [] } }} />
      </QueryClientProvider>
    );
    const [, count, showcase] = /data-count="(\d)"[^>]*>(.*?)<\/div>/.exec(html)!;
    return { count, photos: [...showcase.matchAll(/ src="[^"]*url=%2F(\w+)\.jpg/g)].map(([, name]) => name) };
  };
  expect(pictures([lamp, bowl, tray])).toEqual({ count: "3", photos: ["lamp", "lamp", "bowl"] });
  expect(pictures([lamp])).toEqual({ count: "2", photos: ["lamp", "lamp"] });
});
