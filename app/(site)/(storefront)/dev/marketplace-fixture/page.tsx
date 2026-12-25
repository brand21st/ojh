import { notFound } from "next/navigation";
import { StoreApp } from "@/components/storefront/store-app";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { makeSection, STORE_MOTION, storeLayoutSchema, type StoreLayout } from "@/modules/storefront/layout/schema";
import { findTheme, installTheme } from "@/modules/storefront/layout/themes";
import { applyLayoutPreset, findLayout } from "@/modules/storefront/layout/layouts";
import { StorePolicyScreen } from "@/components/storefront/store-policy-screen";
import { withLook, type LookParams } from "../look";
import { samplePhotoUrls, withPremiumSample } from "../premium-sample";

export const dynamic = "force-dynamic";

/** Every product gets a photo and every category several products. */
function withPhotos(store: typeof marketplaceFixture): typeof marketplaceFixture {
  const items = store.products.items.map((product, index) => ({
    ...product,
    imageUrls: [samplePhotoUrls[index % samplePhotoUrls.length]],
    categoryIds: [store.categories[index % store.categories.length].id],
  }));
  return { ...store, products: { ...store.products, items, featured: items.slice(0, 7), bestSellers: items.slice(7, 13) } };
}

const CASES = ["full", "products", "one", "nophotos", "empty"] as const;
type Case = (typeof CASES)[number];

/** The fixture's store as one of the cases that every layout must look right in. */
function storeOf(example: Case): typeof marketplaceFixture {
  const full = withPhotos(marketplaceFixture);
  if (example === "full" || example === "products") return full;
  const items = example === "empty" ? [] : example === "one" ? full.products.items.slice(0, 1) : full.products.items.map((product) => ({ ...product, imageUrls: [] }));
  return {
    ...full,
    bundles: example === "nophotos" ? full.bundles : [],
    products: { ...full.products, items, featured: items.slice(0, 7), bestSellers: items.slice(7, 13), related: [], total: items.length },
  };
}

/** For a premium layout, what a case shows comes from the sections of ../premium-sample.ts. */
function paramsOf(example: Case, { layout, premium, photos }: { layout?: string; premium?: string; photos?: string }) {
  const design = findLayout(layout ?? premium);
  const written = example === "products" || example === "empty" ? undefined : premium;
  return { layout: layout ?? design?.id, premium: design?.premium || premium ? written ?? (example === "full" ? "full" : "none") : undefined, photos: example === "nophotos" ? "0" : photos };
}

/** Dev-only. `?theme=<id>` renders the Store Builder layout for that theme with sample section content; `&layout=<id>` applies a layout preset on top, `&motion=off|gentle|lively` sets its Motion. `&case=full|products|one|nophotos|empty` shows a layout with everything filled in, products only (nothing written), one product, products without photos, or no products; `premium` then says whose words and photos are used, and alone also which layout, and the last four write nothing without it (`products` and `empty` never do). With `motion` or `case` the theme can be left out. `?classic=1` renders the classic store. `&policy=1` shows a policy page. `&premium=cinema|maison|living|spotlight|utsav|runway|room|auto` shows the premium sections with the mockup's photos, `&photos=0` without photos on products, `&photos=all` (also without `premium`) with a photo on every product and several products in each category, `&count=<n>` with only that many products, `&ends=none|<seconds>` with another end date for the festive countdown. `&layout=<premium id>` with `&premium=<name>|none` applies that layout and its matching look to a store with (or without) those sections filled in, `&match=0` without the look, `&brand=1` with the theme's brand colours. For the look, see ../look.ts. */
export default async function MarketplaceFixturePage({ searchParams }: { searchParams: Promise<{ empty?: string; theme?: string; cats?: string; videos?: string; layout?: string; classic?: string; motion?: string; case?: string; policy?: string; premium?: string; photos?: string; count?: string; ends?: string; match?: string; brand?: string } & LookParams> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const asked = await searchParams;
  const example = CASES.find((one) => one === asked.case);
  const params = example ? { ...asked, ...paramsOf(example, asked) } : asked;
  const empty = params.empty === "1";
  const base = example ? storeOf(example) : empty
    ? { ...marketplaceFixture, bundles: [], products: { ...marketplaceFixture.products, items: [], featured: [], bestSellers: [], total: 0 } }
    : params.photos === "all" ? withPhotos(marketplaceFixture) : marketplaceFixture;
  if (!params.theme && !params.motion && !example) return <StoreApp preview={params.classic === "1" ? { ...base, marketplace: false } : base} workspace="samanga" />;

  const theme = findTheme(params.theme ?? "classic");
  const sample = storeLayoutSchema.parse({
    header: {
      announcement: { enabled: true, text: "Free shipping on prepaid orders above ₹999", href: "#all-products" },
      menu: [{ label: "All products", kind: "section", value: "catalog" }, { label: "Shipping", kind: "policy", value: "shipping" }],
    },
    whatsappButton: { enabled: true },
    productPage: { highlights: [{ title: "Handwoven", body: "Made on traditional looms" }, { title: "Pure cotton", body: "Soft and breathable" }], guarantee: "Packed with care and shipped within 24 hours.", relatedTitle: "Complete the look" },
    sections: example && example !== "full" ? [makeSection("catalog", "catalog")] : [
      makeSection("promo_banner", "promo", { title: "Festive sale is live", body: "Flat 15% off on prepaid orders this week.", ctaLabel: "Shop the sale", ctaHref: "#all-products" }),
      makeSection("testimonials", "reviews", { items: [{ name: "Asha", quote: "Beautiful quality and it reached in 4 days.", rating: 5, location: "Kochi" }, { name: "Ravi", quote: "COD made it easy to try.", rating: 4, location: "Pune" }] }),
      makeSection("video_shopping", "videos", {
        layout: params.videos === "grid" ? "grid" : "reels",
        videos: [
          { url: "https://youtube.com/shorts/dQw4w9WgXcQ", caption: "How it’s made", productIds: [] },
          { url: "https://youtube.com/shorts/dQw4w9WgXcQ", caption: "Styling ideas", productIds: [] },
          { url: "https://youtube.com/shorts/dQw4w9WgXcQ", caption: "Unboxing", productIds: [] },
        ],
      }),
      makeSection("countdown", "drop", { title: "Ends soon", body: "Reserve the pieces before they disappear.", endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }),
      makeSection("rich_text", "story", { title: "Our story", body: "Handmade in small batches by artisans we know by name." }),
      makeSection("catalog", "catalog"),
    ],
  });
  const preset = findLayout(params.layout);
  const themed = withLook(installTheme(sample, theme, { applyLayout: true }), params);
  const installed = preset ? applyLayoutPreset(themed, preset) : themed;
  const catStyle = ["tiles", "round", "mosaic", "photo", "rows"].includes(params.cats ?? "") ? params.cats : null;
  const layout = catStyle
    ? { ...installed, sections: installed.sections.map((s) => (s.type === "category_grid" ? { ...s, settings: { ...s.settings, style: catStyle } } : s)) as typeof installed.sections }
    : installed;
  // Show the sample sections the theme would otherwise keep hidden.
  // Fixture product ids aren't UUIDs (the schema rightly drops them), so attach them after parsing.
  const videoIds = base.products.items.slice(0, 3).map((p) => p.id);
  const visible = {
    ...layout,
    motion: STORE_MOTION.find((level) => level === params.motion) ?? layout.motion,
    sections: layout.sections.map((s) =>
      s.type === "video_shopping"
        ? { ...s, visible: preset ? s.visible : true, settings: { ...s.settings, videos: (s.settings as { videos: Array<Record<string, unknown>> }).videos.map((v, i) => ({ ...v, productIds: [...videoIds.slice(i), ...videoIds.slice(0, i)] })) } }
        // With a layout preset, keep its hidden sections hidden so the page shows exactly that layout.
        : { ...s, visible: preset ? s.visible : true }
    ),
  } as typeof layout;
  const store = {
    ...base,
    marketplace: true,
    layout: visible,
    accentColor: visible.tokens.accent,
    whatsappPhone: "9876543210",
    sectionProducts: {
      videos: base.products.items.slice(0, 3),
      // Category rows ("<sectionId>:<categoryId>") from the fixture catalog.
      ...Object.fromEntries(
        visible.sections
          .filter((s) => s.type === "category_grid" || s.type === "profile_tabs")
          .flatMap((s) => base.categories.map((c) => [`${s.id}:${c.id}`, base.products.items.filter((p) => p.categoryIds?.includes(c.id)).slice(0, 8)]))
      ),
    },
  };
  if (params.policy === "1") return <StorePolicyScreen store={store} title="Shipping policy" body={"We pack every order within 24 hours.\n\nIndia Post then delivers it in 4 to 7 days."} />;
  const arrange = preset?.premium
    ? (current: StoreLayout) => {
        const applied = applyLayoutPreset(current, preset, { look: params.match !== "0", keepBrandColors: params.brand === "1" });
        return params.motion ? { ...applied, motion: visible.motion } : applied;
      }
    : undefined;
  return <StoreApp preview={withPremiumSample(store, params.premium, params.photos !== "0", Number(params.count) || undefined, params.ends, arrange, example === "full") ?? store} workspace="samanga" />;
}
