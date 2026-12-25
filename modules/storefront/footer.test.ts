import { describe, expect, it } from "vitest";
import { emptyOrganizationPolicies } from "@/modules/vachat/policies";
import {
  assembleStoreFooter,
  DEFAULT_FOOTER_CONFIG,
  normalizeStorefrontFooterConfig,
  policyBodyForSlug,
  sanitizePublicHttpUrl,
} from "@/modules/storefront/footer";

const sources = {
  storeName: "Zoura Parfums",
  logoUrl: "https://cdn.example/logo.png",
  tagline: "Attars from Kannauj",
  accentColor: "#E11D48",
  workspace: "zoura-parfums",
  organization: {
    name: "Zoura Parfums LLP",
    phone: "9876543210",
    line1: "12 Perfume Lane",
    line2: "",
    city: "Kannauj",
    state: "Uttar Pradesh",
    pincode: "209725",
  },
  email: "hello@zoura.example",
  policies: {
    ...emptyOrganizationPolicies(),
    privacyPolicyBody: "We keep your data private.",
    termsBody: "Pay before dispatch.",
    shippingPolicyBody: "Ships in 2 days.",
    returnsBody: "7 day returns.",
  },
  categories: [{ name: "Attars", slug: "attars" }],
  hasProducts: true,
  hasBestSellers: true,
  payments: { prepaid: true, cod: true, partial: true },
};

describe("storefront footer config", () => {
  it("defaults missing jsonb to enabled columns layout", () => {
    const parsed = normalizeStorefrontFooterConfig(null);
    expect(parsed.enabled).toBe(true);
    expect(parsed.layout).toBe("columns");
    expect(parsed.social.order).toEqual(["instagram", "facebook", "youtube", "x", "linkedin"]);
  });

  it("rejects javascript URLs", () => {
    expect(sanitizePublicHttpUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizePublicHttpUrl("https://instagram.com/zoura")).toContain("instagram.com");
  });
});

describe("assembleStoreFooter", () => {
  it("maps settings contact, policies, and payments without empty sections", () => {
    const footer = assembleStoreFooter(DEFAULT_FOOTER_CONFIG, sources);
    expect(footer?.brand?.name).toBe("Zoura Parfums");
    expect(footer?.support.map((item) => item.href)).toEqual([
      "tel:9876543210",
      "mailto:hello@zoura.example",
      "https://wa.me/919876543210",
    ]);
    expect(footer?.policies.map((item) => item.href)).toEqual([
      "/store/zoura-parfums/privacy-policy",
      "/store/zoura-parfums/terms",
      "/store/zoura-parfums/shipping",
      "/store/zoura-parfums/returns",
    ]);
    expect(footer?.business?.lines).toContain("India");
    expect(footer?.trust.map((item) => item.label)).toEqual([
      "Secure Checkout",
      "Prepaid",
      "COD",
      "Partial Payment",
      "Order Tracking",
    ]);
    expect(footer?.shop.some((item) => item.label === "Attars")).toBe(true);
  });

  it("hides missing contact, policies, and socials", () => {
    const footer = assembleStoreFooter(DEFAULT_FOOTER_CONFIG, {
      ...sources,
      organization: { name: "Zoura", phone: "", line1: "", line2: "", city: "", state: "", pincode: "" },
      email: null,
      policies: emptyOrganizationPolicies(),
      categories: [],
      hasProducts: false,
      hasBestSellers: false,
      payments: { prepaid: false, cod: false, partial: false },
    });
    expect(footer?.support).toEqual([]);
    expect(footer?.policies).toEqual([]);
    expect(footer?.shop).toEqual([]);
    expect(footer?.social).toEqual([]);
    expect(footer?.trust.map((item) => item.label)).toEqual(["Secure Checkout", "Order Tracking"]);
    expect(footer?.business?.lines).toEqual([]);
  });

  it("returns null when the footer is disabled", () => {
    expect(assembleStoreFooter({ ...DEFAULT_FOOTER_CONFIG, enabled: false }, sources)).toBeNull();
  });

  it("only emits enabled social URLs in configured order", () => {
    const config = normalizeStorefrontFooterConfig({
      social: {
        order: ["youtube", "instagram"],
        items: {
          youtube: { enabled: true, url: "https://youtube.com/@zoura" },
          instagram: { enabled: false, url: "https://instagram.com/zoura" },
          facebook: { enabled: true, url: "https://facebook.com/zoura" },
        },
      },
    });
    const footer = assembleStoreFooter(config, sources);
    expect(footer?.social.map((item) => item.id)).toEqual(["youtube", "facebook"]);
  });

  it("a store with no pages has the same footer as before", () => {
    // Taken from the code before pages existed.
    const before = {
      appearance: { layout: "columns", backgroundColor: "#18181b", textColor: "#d4d4d8", headingColor: "#fafafa", accentColor: "#E11D48", borderColor: "#3f3f46" },
      brand: { logoUrl: "https://cdn.example/logo.png", name: "Zoura Parfums", tagline: "Attars from Kannauj" },
      shop: [
        { label: "All Products", href: "/store/zoura-parfums#all-products" },
        { label: "Attars", href: "/store/zoura-parfums/category/attars" },
        { label: "Best Sellers", href: "/store/zoura-parfums#best-sellers" },
      ],
      support: [
        { label: "9876543210", href: "tel:9876543210" },
        { label: "hello@zoura.example", href: "mailto:hello@zoura.example" },
        { label: "WhatsApp", href: "https://wa.me/919876543210", external: true },
      ],
      policies: [
        { label: "Privacy Policy", href: "/store/zoura-parfums/privacy-policy" },
        { label: "Terms & Conditions", href: "/store/zoura-parfums/terms" },
        { label: "Shipping Policy", href: "/store/zoura-parfums/shipping" },
        { label: "Return / Refund Policy", href: "/store/zoura-parfums/returns" },
      ],
      social: [],
      business: { name: "Zoura Parfums LLP", lines: ["12 Perfume Lane", "Kannauj, Uttar Pradesh, 209725", "India"] },
      trust: [{ label: "Secure Checkout" }, { label: "Prepaid" }, { label: "COD" }, { label: "Partial Payment" }, { label: "Order Tracking", href: "/track" }],
      poweredBy: true,
      copyrightName: "Zoura Parfums",
    };
    expect(assembleStoreFooter(DEFAULT_FOOTER_CONFIG, sources)).toEqual({ ...before, pages: [] });
    expect(assembleStoreFooter(DEFAULT_FOOTER_CONFIG, { ...sources, pages: [] })).toEqual({ ...before, pages: [] });
  });

  it("links pages with showInFooter in the order given, unless the switch is off", () => {
    const pages = [
      { slug: "about", title: "About us", showInFooter: true },
      { slug: "diwali-sale", title: "Diwali sale", showInFooter: false },
      { slug: "faq", title: "Questions", showInFooter: true },
    ];
    // A footer saved before pages existed has no switch for them.
    const saved = normalizeStorefrontFooterConfig({ sections: { shop: false } });
    expect(saved.sections).toMatchObject({ shop: false, pages: true });
    expect(assembleStoreFooter(saved, { ...sources, pages })?.pages).toEqual([
      { label: "About us", href: "/store/zoura-parfums/pages/about" },
      { label: "Questions", href: "/store/zoura-parfums/pages/faq" },
    ]);
    const off = normalizeStorefrontFooterConfig({ sections: { pages: false } });
    expect(assembleStoreFooter(off, { ...sources, pages })?.pages).toEqual([]);
  });
});

describe("policyBodyForSlug", () => {
  it("hides disabled policy bodies", () => {
    expect(policyBodyForSlug("privacy-policy", sources.policies)).toContain("private");
    expect(policyBodyForSlug("privacy-policy", { ...sources.policies, privacyPolicyEnabled: false })).toBe("");
  });
});
