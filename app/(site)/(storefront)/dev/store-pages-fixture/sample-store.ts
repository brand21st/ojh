import type { StorePayload } from "@/components/storefront/store-types";
import { DEFAULT_FOOTER_CONFIG } from "@/modules/storefront/footer";
import { defaultSections, makeSection, storeLayoutSchema, type LayoutSection, type StoreLayout } from "@/modules/storefront/layout/schema";
import { findTheme, installTheme } from "@/modules/storefront/layout/themes";
import type { PageContent, PageKind } from "@/modules/storefront/pages/content";
import type { StoreFacts } from "@/modules/storefront/pages/facts";
import { landingPage, readyMadePage } from "@/modules/storefront/pages/ready-made";
import { buildStorefrontPreview, type PreviewCategory, type StorefrontPreviewSettings } from "@/modules/storefront/preview";
import type { ProductRecord } from "@/types/api";

export const WORKSPACE = "sample-store";
const STORE_NAME = "Sample Store";
const PHOTO = "/images/postbus-india-post-shipping-dashboard.webp";
const uuid = (group: number, n: number) => `00000000-0000-4000-8${String(group).padStart(3, "0")}-${String(n).padStart(12, "0")}`;

export const categories: PreviewCategory[] = ["Apparel", "Home", "Kitchen"].map((name, i) => ({ id: uuid(1, i + 1), name, slug: name.toLowerCase(), active: true }));

export const products: ProductRecord[] = [
  "Handloom cotton stole with a long display name", "Brass diya pair", "Spice box", "Copper bottle", "Jute tote", "Neem comb",
  "Incense set", "Clay cup", "Block print cushion", "Palm leaf basket", "Wooden spoon set", "Cotton yarn",
].map((name, i) => ({
  id: uuid(2, i + 1), name, sku: `SAMPLE-${i + 1}`, publicSlug: `product-${i + 1}`, price: 150 + i * 90, compareAtPrice: i % 3 ? null : 990 + i * 90, weightGrams: 200,
  active: true, storeVisible: true, prepaidEnabled: true, codEnabled: true, codAdvancePercent: 0, returnAvailable: true, onHand: i === 6 ? 0 : 8, reserved: 0,
  description: "Made in small batches and packed with care.", categoryIds: [categories[i % 3].id], imageUrls: i % 4 === 3 ? [] : [i % 2 ? "/ind.jpg" : PHOTO],
  bestSeller: i < 4, optionValues: {}, variantPosition: 0,
}));

export const facts: StoreFacts = {
  contact: { whatsapp: "9800000000", phone: "9800000000", email: "hello@example.com", addressLines: ["12 Market Road", "Near the bus stand", "Kochi, Kerala, 682001", "India"] },
  delivery: { version: 1, charge: 60, freeAbove: 999, codFee: 40 },
  cod: "all", prepaid: "all", codAdvance: false, onlinePayment: false, returnsPolicy: true,
};

const readyMade = { storeName: STORE_NAME, description: "Handmade goods, packed for delivery across India", city: "Kochi", state: "Kerala", categories: categories.map((category) => category.name) };
export const readyMadeContent = (kind: Exclude<PageKind, "custom">) => readyMadePage(kind, readyMade);
export const landingContent = (title: string) => landingPage(title, categories[0].id);

const questions = [
  { question: "Do you deliver to villages?", answer: "Yes. India Post delivers to every PIN code." },
  { question: "How long does an order take to arrive when I live far away from the city where your workshop is?", answer: "Most orders arrive in 4 to 7 days.\nRemote places can take a little longer." },
];

export type SamplePage = { kind: PageKind; slug: string; content: PageContent };

export function samplePages(): SamplePage[] {
  const about = readyMadeContent("about");
  const faq = readyMadeContent("faq");
  const sale = landingContent("Festive sale");
  return [
    {
      kind: "about", slug: "about",
      content: { ...about, sections: [
        ...about.sections,
        makeSection("image_text", "workshop", { title: "Our workshop", body: "Every piece is made by hand.\n\nCome and see us at work.", imageUrl: PHOTO, imageAlt: "The workshop", side: "right", ctaLabel: "Contact us", ctaHref: "/pages/contact" }),
        makeSection("featured_products", "picks", { title: "Our favourites", display: "grid", productIds: products.slice(0, 4).map((product) => product.id) }),
      ] },
    },
    { kind: "contact", slug: "contact", content: { ...readyMadeContent("contact"), sections: [makeSection("contact_details", "contact", { body: "We reply from 10 am to 6 pm, Monday to Saturday." })] } },
    { kind: "faq", slug: "faq", content: { ...faq, sections: [makeSection("faq", "faq", { items: questions })] } },
    {
      kind: "custom", slug: "sale",
      content: { ...sale, showInFooter: true, sections: [
        ...sale.sections,
        makeSection("promo_banner", "offer", { title: "15% off prepaid orders", body: "This week only.", ctaLabel: "Read more", ctaHref: "/pages/about" }),
        makeSection("testimonials", "reviews", { items: [{ name: "Asha", quote: "Beautiful quality, and it arrived in four days.", rating: 5, location: "Kochi" }, { name: "Ravi", quote: "Easy to order.", rating: 4, location: "Pune" }] }),
      ] },
    },
  ];
}

/** The published design of the sample store. `classic` has none. */
export function sampleLayout(themeId: string | undefined): StoreLayout | null {
  if (themeId === "classic") return null;
  const base = storeLayoutSchema.parse({
    header: {
      announcement: { enabled: true, text: "Free delivery on orders above ₹999", href: "/pages/sale" },
      menu: [{ label: "About us", kind: "url", value: "/pages/about" }, { label: "All products", kind: "section", value: "catalog" }, { label: "Contact", kind: "url", value: "/pages/contact" }],
    },
    whatsappButton: { enabled: true },
    sections: defaultSections(),
  });
  return installTheme(base, findTheme(themeId ?? "nest"), { applyLayout: true });
}

export function sampleSettings(pages: Array<Pick<SamplePage, "slug" | "content">>): StorefrontPreviewSettings {
  return {
    storeName: STORE_NAME, logoUrl: null, accentColor: "#9f1239", seoTitle: null, seoDescription: "Handmade goods, packed for delivery across India.",
    marketplace: true, delivery: facts.delivery, featuredProductIds: [products[0].id, products[2].id], slides: [], workspace: WORKSPACE, whatsappPhone: "9800000000",
    footer: { ...DEFAULT_FOOTER_CONFIG, social: { ...DEFAULT_FOOTER_CONFIG.social, items: { ...DEFAULT_FOOTER_CONFIG.social.items, instagram: { enabled: true, url: "https://instagram.com/example" } } } },
    pageLinks: pages.map(({ slug, content }) => ({ slug, title: content.title, showInFooter: content.showInFooter })),
    footerSources: {
      organization: { name: STORE_NAME, phone: "9800000000", line1: "12 Market Road", city: "Kochi", state: "Kerala", pincode: "682001" },
      email: "hello@example.com",
      payments: { prepaid: true, cod: true, partial: false },
      policies: {
        privacyPolicyBody: "Sample", privacyPolicyEnabled: true, termsBody: "Sample", termsEnabled: true,
        shippingPolicyBody: "Sample", shippingPolicyEnabled: true, returnsBody: "Sample", returnsEnabled: true,
      },
    },
  };
}

type HeroSettings = LayoutSection<"hero">["settings"];

export function samplePageStore({ page, theme, hero, image }: { page: string; theme?: string; hero?: string; image?: string }): StorePayload {
  const pages = samplePages();
  const found = pages.find((item) => item.slug === page);
  const imageUrl = image === "broken" ? "/images/missing.webp" : image === "own" ? "/ind.jpg" : "";
  const sections = found?.content.sections.map((section) =>
    section.type === "hero" ? { ...section, settings: { ...(section.settings as HeroSettings), style: (hero ?? "split") as HeroSettings["style"], imageUrl } } : section
  );
  return buildStorefrontPreview({
    settings: sampleSettings(pages), products, categories, bundles: [], facts,
    drafts: { layout: sampleLayout(theme), page: found && sections ? { ...found, content: { ...found.content, sections } } : null },
  });
}
