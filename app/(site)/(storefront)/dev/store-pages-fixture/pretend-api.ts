import type { StoreBuilderState, StoreDraft } from "@/modules/storefront/builder";
import { normalizeStoreLayout } from "@/modules/storefront/layout/schema";
import { blankPage } from "@/modules/storefront/pages/ready-made";
import { freeSlug, isPageSlug, MAX_PAGES, normalizePageContent, publishProblem, slugFromTitle, STALE_PAGE_MESSAGE, type PageContent, type PageKind } from "@/modules/storefront/pages/content";
import { READY_MADE_TITLES } from "@/modules/storefront/pages/ready-made";
import type { StorePageState } from "@/modules/storefront/pages/service";
import { premiumForms } from "../premium-sample";
import { categories, facts, landingContent, products, readyMadeContent, sampleLayout, samplePages, sampleSettings, WORKSPACE } from "./sample-store";

/** Answers the dashboard's and the store's /api calls inside the browser. Everything is forgotten on reload. */

type Row = { id: string; kind: PageKind; slug: string; draft: PageContent | null; published: PageContent | null; stamp: number; locked: boolean };
type Body = Record<string, unknown>;
type Options = { role: string; full: boolean; theme: string | undefined; /** Customize starts with one of each premium section. */ forms?: boolean };

const PAGES = "/api/v1/inventory/storefront/pages";
const BUILDER = "/api/v1/inventory/storefront/builder";
const START = Date.UTC(2026, 11, 24);
const pageId = (n: number) => `00000000-0000-4000-8003-${String(n).padStart(12, "0")}`;
const at = (stamp: number) => new Date(START + stamp).toISOString();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

class Refusal extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
  }
}
const missing = () => new Refusal(404, "Page not found.", "RESOURCE_NOT_FOUND");
const stale = () => new Refusal(409, STALE_PAGE_MESSAGE, "CONFLICT");

function createPretendApi({ role, full, theme, forms }: Options) {
  let ids = 0;
  let stamp = 0;
  const add = (kind: PageKind, slug: string, content: PageContent, published = false): Row => {
    const row = { id: pageId(++ids), kind, slug: freeSlug(slug, rows.map((item) => item.slug)), draft: published ? null : content, published: published ? content : null, stamp: ++stamp, locked: published };
    rows.push(row);
    return row;
  };
  const rows: Row[] = [];
  // FAQ stays a ready-made suggestion.
  for (const { kind, slug, content } of samplePages()) if (kind !== "faq") add(kind, slug, content, true);
  const long = "Handmade gifts for every festival, wedding, birthday and housewarming this year";
  add("custom", slugFromTitle(long), blankPage(long));
  add("custom", "unbroken", blankPage("Handmadegiftsforeveryfestivalweddingbirthdayandhousewarmingthisyear"));
  while (full && rows.length < MAX_PAGES) add("custom", "page", blankPage(`Page ${rows.length + 1}`));

  const layout = sampleLayout(theme);
  const draftLayout = layout ?? sampleLayout("classic-draft")!;
  let design: Omit<StoreBuilderState, "draftDigest"> = {
    draft: { layout: forms ? { ...draftLayout, sections: premiumForms(products.map(({ id }) => id)) } : draftLayout, footer: sampleSettings([]).footer, featuredProductIds: sampleSettings([]).featuredProductIds },
    draftUpdatedAt: null, publishedLayout: layout, publishedAt: layout ? at(0) : null, hasUnpublishedChanges: false, businessCategory: null,
  };

  const builderState = (): StoreBuilderState => ({ ...design, draftDigest: JSON.stringify(design.draft) });

  const state = ({ id, kind, slug, draft, published, stamp: n, locked }: Row): StorePageState => {
    const content = draft ?? published ?? blankPage("");
    return {
      id, kind, slug, title: content.title, status: published ? "live" : locked ? "hidden" : "draft", hasUnpublishedChanges: draft !== null && !same(draft, published),
      publishedAt: published ? at(n) : null, content, draftUpdatedAt: at(n), slugLocked: locked,
    };
  };
  const summary = (row: Row) => {
    const { id, kind, slug, title, status, hasUnpublishedChanges, publishedAt } = state(row);
    return { id, kind, slug, title, status, hasUnpublishedChanges, publishedAt };
  };
  const roomForOne = () => {
    if (rows.length >= MAX_PAGES) throw new Refusal(422, `You can have up to ${MAX_PAGES} pages.`, "VALIDATION_ERROR");
  };
  const createPage = (input: Body) => {
    roomForOne();
    if (input.kind !== "custom") return add(input.kind as PageKind, input.kind as string, readyMadeContent(input.kind as "about" | "contact" | "faq"));
    const title = String(input.title);
    return add("custom", slugFromTitle(title), input.template === "landing" ? landingContent(title) : blankPage(title));
  };

  function pageCall(method: string, [id, action]: string[], query: URLSearchParams, body: Body) {
    if (!id) return method === "POST" ? state(createPage(body)) : { pages: rows.map(summary), readyMade: (["about", "contact", "faq"] as const).filter((kind) => !rows.some((row) => row.kind === kind)).map((kind) => ({ kind, title: READY_MADE_TITLES[kind] })) };
    if (id === "facts") return facts;
    if (id === "image") return { url: "/ind.jpg" };
    const row = rows.find((item) => item.id === id);
    if (!row) throw missing();
    if (method === "GET") return state(row);
    if (!action) {
      rows.splice(rows.indexOf(row), 1);
      return { deleted: true };
    }
    if (action === "duplicate") {
      roomForOne();
      const { content } = state(row);
      const title = `Copy of ${content.title}`.slice(0, 80).trim();
      return state(add("custom", slugFromTitle(title), { ...content, title, showInFooter: false }));
    }
    if (action !== "hide" && (method === "DELETE" ? query.get("expectedDraftUpdatedAt") : body.expectedDraftUpdatedAt) !== at(row.stamp)) throw stale();
    if (action === "hide") Object.assign(row, { draft: row.draft ?? row.published, published: null });
    else if (action === "publish") {
      const problem = row.draft ? publishProblem(row.draft) : "There are no changes to publish.";
      if (problem) throw new Refusal(422, problem, "VALIDATION_ERROR");
      Object.assign(row, { published: row.draft, draft: null, locked: true });
    } else if (method === "DELETE") row.draft = null;
    else {
      const slug = String(body.slug);
      if (rows.some((item) => item !== row && item.slug === slug)) throw new Refusal(409, "Another page already uses that address.", "CONFLICT");
      if (!isPageSlug(slug)) throw new Refusal(422, "That address can't be used.", "VALIDATION_ERROR");
      Object.assign(row, { draft: normalizePageContent(body.content), slug });
    }
    row.stamp = ++stamp;
    return state(row);
  }

  function builderCall(method: string, action: string | undefined, query: URLSearchParams, body: Body): unknown {
    if (action === "product-summaries") {
      return (query.get("ids") ?? "").split(",").map((id) => {
        const product = products.find((item) => item.id === id);
        return { id, name: product?.name ?? "Deleted product", sku: product?.sku ?? null, imageUrl: product?.imageUrls?.[0] ?? null, visible: Boolean(product), missing: !product };
      });
    }
    if (method === "GET") return builderState();
    if (action === "publish") design = { ...design, draftUpdatedAt: null, publishedLayout: design.draft.layout, publishedAt: at(++stamp), hasUnpublishedChanges: false };
    else if (method === "DELETE") design = { ...design, draft: { ...design.draft, layout: design.publishedLayout ?? design.draft.layout }, draftUpdatedAt: null, hasUnpublishedChanges: false };
    else if (method === "PUT") {
      const { layout: next, footer, featuredProductIds } = body as unknown as StoreDraft;
      design = { ...design, draft: { layout: normalizeStoreLayout(next) ?? next, footer, featuredProductIds }, draftUpdatedAt: at(++stamp), hasUnpublishedChanges: true };
    }
    return builderState();
  }

  function quote(body: Body) {
    const lines = (body.items as Array<{ productId: string; quantity: number }> | undefined) ?? [];
    const priced = lines.map(({ productId, quantity }) => ({ productId, quantity, unitPrice: products.find((product) => product.id === productId)?.price ?? 0 }));
    const subtotal = priced.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
    const charge = subtotal >= (facts.delivery.freeAbove ?? Infinity) ? 0 : facts.delivery.charge;
    const codFee = body.paymentPreference === "COD" ? facts.delivery.codFee : 0;
    const total = subtotal + charge + codFee;
    return { quoteVersion: `${total}`, items: priced, lines: priced, subtotal, total, amountDueNow: 0, delivery: { charge, codFee }, coupon: null, couponError: null };
  }

  return function answer(method: string, url: URL, body: Body): unknown {
    const { pathname, searchParams } = url;
    if (pathname.startsWith(PAGES)) return pageCall(method, pathname.slice(PAGES.length + 1).split("/"), searchParams, body);
    if (pathname.startsWith(BUILDER)) return builderCall(method, pathname.slice(BUILDER.length + 1).split("/")[0], searchParams, body);
    switch (pathname) {
      case "/api/v1/me":
        return {
          user: { id: pageId(900), email: "owner@example.com", fullName: "Sample Owner" }, role, organization: { id: pageId(901), name: "Sample Store", slug: WORKSPACE },
          subscription: { status: "ACTIVE", trial: false, coverageEnded: false },
        };
      case "/api/v1/inventory/storefront": {
        const live = rows.flatMap((row) => (row.published ? [{ slug: row.slug, content: row.published }] : []));
        return { ...sampleSettings(live), published: true, storeUrl: `${url.origin}/store/${WORKSPACE}`, footerPreview: null, featuredProducts: [], publishedLayout: design.publishedLayout };
      }
      case "/api/v1/inventory/storefront/versions":
      case "/api/v1/inventory/bundles":
        return [];
      case "/api/v1/inventory/categories":
        return categories;
      case "/api/v1/products": {
        const term = (searchParams.get("q") ?? "").toLowerCase();
        const items = products.filter((product) => product.name.toLowerCase().includes(term));
        return { items, page: 1, pageSize: 100, total: items.length };
      }
      case "/api/v1/public/store/product":
        throw new Refusal(503, "The sample store has no product service.", "PROVIDER_ERROR");
      case "/api/v1/public/store/quote":
        return quote(body);
      case "/api/v1/public/store/checkout":
        return { status: "new" };
      default:
        throw new Refusal(404, "The sample store does not have this.", "NOT_FOUND");
    }
  };
}

let started: string | null = null;
let current: ReturnType<typeof createPretendApi> | null = null;

/** Starts once per page load, before the first request. */
export function startPretendApi(options: Options) {
  const key = JSON.stringify(options);
  if (typeof window === "undefined" || started === key) return;
  const realFetch = started ? null : window.fetch.bind(window);
  started = key;
  current = createPretendApi(options);
  if (!realFetch) return;
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request?.url ?? String(input), window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const text = typeof init?.body === "string" ? init.body : "";
    try {
      return Response.json({ success: true, message: "OK", data: current!((init?.method ?? "GET").toUpperCase(), url, text ? (JSON.parse(text) as Body) : {}), errors: [] });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return Response.json({ success: false, message: error.message, data: null, errors: [{ code: error.code }] }, { status: error.status });
    }
  };
}
