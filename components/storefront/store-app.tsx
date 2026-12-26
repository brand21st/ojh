"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties, type MouseEvent, type Ref } from "react";
import dynamic from "next/dynamic";
import { MarketplaceHome, EMPTY_FILTERS, type CatalogFilters } from "./marketplace-home";
import { MarketplaceProduct } from "./marketplace-product";
import marketStyles from "./marketplace.module.css";
import { MotionContext, useMotionLevel, type StoreMotionHandle } from "./store-motion";
import { loadParts, partsOf, StoreArrivals, StoreParts } from "./store-parts";
import { contrastText, onAccent } from "@/modules/storefront/config";
import { darkStore, tileText } from "@/modules/storefront/layout/contrast";
import { bundleCartLine, cartRequest, ungroupBundle } from "@/modules/storefront/cart";
import { isMissingProduct, mergeRefreshedCart, readCart, writeCart } from "@/modules/storefront/cart-storage";
import type { OptionsFailure } from "@/components/storefront/variant-picker";
import { clearPendingOrder, provesNoOrder, readPendingOrder, savePendingOrder } from "@/modules/storefront/pending-order";
import { commerceEvent, emitStoreEvent } from "@/modules/storefront/tracking-events";
import { StoreTracking } from "./store-tracking";
import { usePreviewEditing, usePreviewSelected } from "./preview-mark";
import { loadViewed, profileOf, saveViewed, storyItems, isAboveTabs, tabOfHash, tabOfSection, tabOfUrl, TAB_ROW_TOP, writeTab, type ProfileTab, type ProfileView } from "./profile";
import type { ProductViewerProps } from "./product-viewer";
import { StoreBaseProvider, useStoreHref } from "./store-base";
import { CouponBanner } from "./coupon-field";
import { useStoreCoupon } from "./coupon-storage";
import { readInstagramClick, useInstagramClick } from "./instagram-click";
import { rememberBuyerPhone } from "./fast-checkout";
import { CheckoutForm } from "./checkout-form";
import { ShoppingBag } from "lucide-react";
import { StoreOrderSuccess, type StoreOrderReceipt } from "@/components/storefront/order-success";
import type { OnlinePaymentHandle } from "@/components/storefront/online-payment";
import { StoreHome } from "@/components/storefront/store-home";
import { StoreSkeleton } from "@/components/storefront/store-skeleton";
import type { CartLine, StoreCategory, StorePayload, StoreProduct, StoreProductDetail, StoreVariant, StoreBundle } from "@/components/storefront/store-types";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/hooks/use-api";
import { extractIndiaMobileDigits } from "@/lib/phone/india-whatsapp";
import { publicOrderLinkApiPath } from "@/modules/customer-order-links/schema";
import { formatStorePrice } from "@/modules/storefront/pricing";
import { summarizeReturnPolicy } from "@/modules/products/return-policy";
import { createCheckoutDraft } from "@/modules/storefront/checkout-draft";
import { onlinePaymentFields } from "@/modules/storefront/online-checkout";
import { pickStoreRecommendations } from "@/modules/storefront/recommendations";
import { cardName, cartProduct, hasVariants, selectVariant } from "@/modules/storefront/variants";
import { trendingProducts } from "@/modules/storefront/trending";

type StoreRef = { workspace?: string; publicId?: string; token?: string };
const CartSheet = dynamic(() => import("./cart-sheet").then((m) => m.CartSheet));
const ProductDetailSheet = dynamic(() => import("./product-detail-sheet").then((m) => m.ProductDetailSheet));

/** Loaded when a shopper opens the first story or photo. */
const loadViewer = () => import("./product-viewer").then((module) => module.default);
/** A story that takes longer opens the category instead. */
const STORY_WAIT_MS = 8000;
const STORY_READ = 48;

/** Runs once React has put a newly opened tab on the page. Without a target it only follows a row that is stuck to the header. */
function scrollInTab(target?: string) {
  requestAnimationFrame(() => {
    const row = document.getElementById(TAB_ROW_TOP);
    const element = target ? document.getElementById(target) : null;
    if (element && element !== row) {
      element.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
    } else if (row && (element === row || row.getBoundingClientRect().top < (row.nextElementSibling?.getBoundingClientRect().top ?? 0) - 1)) {
      row.scrollIntoView({ behavior: "instant", block: "start" });
    }
  });
}

function cartKey(workspace: string) {
  return `postbus-store-cart:${workspace}`;
}

function loadCart(key: string) {
  try {
    return readCart(window.localStorage, window.sessionStorage, key, Date.now());
  } catch {
    // Browsers that block storage throw on reading window.localStorage itself.
    return [];
  }
}

function saveCart(key: string, lines: CartLine[]) {
  try {
    writeCart(window.localStorage, key, lines, Date.now());
  } catch {
    // storage unavailable
  }
}

/** An id kept in this browser tab, made on first use. Where storage is blocked the caller has to remember it. */
function tabId(key: string) {
  try {
    const saved = window.sessionStorage.getItem(key);
    if (saved) return saved;
  } catch {
    // storage unavailable
  }
  const id = crypto.randomUUID();
  try {
    window.sessionStorage.setItem(key, id);
  } catch {
    // storage unavailable
  }
  return id;
}

/** A new product list. A profile keeps its other rows and its product count, because they stay on the page beside it. */
function withProducts(store: StorePayload, products: StorePayload["products"]): StorePayload {
  if (!profileOf(store)) return { ...store, products };
  return { ...store, productTotal: store.productTotal ?? store.products.total, products: { ...store.products, ...products } };
}

function loadPendingOrder(key: string) {
  try {
    return readPendingOrder(window.localStorage, key, Date.now());
  } catch {
    return null;
  }
}

function storePendingOrder(key: string, sentAt: number | null) {
  try {
    if (sentAt === null) clearPendingOrder(window.localStorage, key);
    else savePendingOrder(window.localStorage, key, sentAt);
  } catch {
    // storage unavailable
  }
}

function catalogParams(ref: StoreRef, page: number, pageSize: number, query: string, categoryId: string, filters: CatalogFilters = EMPTY_FILTERS) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (ref.workspace) params.set("workspace", ref.workspace);
  if (ref.publicId) params.set("code", ref.publicId);
  if (ref.token) params.set("token", ref.token);
  if (query.trim()) params.set("q", query.trim());
  if (categoryId !== "all") params.set("categoryId", categoryId);
  params.set("sort", filters.sort);
  if (filters.priceMin !== "") params.set("priceMin", filters.priceMin);
  if (filters.priceMax !== "") params.set("priceMax", filters.priceMax);
  if (filters.inStock) params.set("inStock", "true");
  return params;
}

/**
 * The state for a step of this store's own. It keeps Next's marks: a step without them is told to the router, which
 * writes that address back a moment later, over the category or filter that was added to it since.
 */
function stepState(): Record<string, unknown> {
  const state: Record<string, unknown> = { ...window.history.state };
  for (const own of ["storefrontProduct", "storefrontView", "storefrontScroll"]) delete state[own];
  return state;
}

type StoreAppProps = StoreRef & {
  initialStore?: StorePayload | null;
  initialProduct?: StoreProductDetail | null;
  initialCategoryId?: string;
  /** The tab a profile's address asks for (askedTab), so the server's HTML already shows it. */
  initialTab?: ProfileTab;
  preview?: StorePayload | null;
  /** `""` on the merchant's own subdomain, `/store/{slug}` on the PostBus host. Unset in previews. */
  basePath?: string;
  /** Lets the editor's preview replay the motion. */
  motionRef?: Ref<StoreMotionHandle>;
};

type DarkStore = ReturnType<typeof darkStore>;

/** Store Builder tokens as data attributes (variants) and CSS variables; classic stores keep accent/secondary/font only. */
function storeThemeAttributes(store: StorePayload, dark: DarkStore) {
  const tokens = store.layout?.tokens;
  if (!tokens) return { "data-font": store.theme?.font ?? "geist" };
  return {
    "data-font": tokens.font,
    "data-heading-font": tokens.headingFont,
    "data-radius": tokens.radius,
    "data-card": tokens.card,
    "data-header": tokens.header,
    "data-density": tokens.density,
    "data-theme": store.layout?.themeId,
    "data-mobile-nav": tokens.mobileNav ? "true" : undefined,
    "data-surface": dark ? "dark" : undefined,
    "data-scale": store.marketplace && tokens.scale === "display" ? "display" : undefined,
  };
}

function storeThemeVars(store: StorePayload, dark: DarkStore) {
  const tokens = store.layout?.tokens;
  const accent = tokens?.accent ?? store.accentColor;
  const accentText = contrastText(accent);
  return {
    "--accent": accent,
    "--accent-text": accentText,
    ...(tileText(accent) === accentText ? {} : { "--tile-text": tileText(accent) }),
    "--secondary": tokens?.secondary ?? store.theme?.secondaryColor,
    ...(tokens ? { "--page": tokens.background, "--ink": tokens.ink } : {}),
    ...dark,
  };
}

export function StoreApp({ basePath, ...props }: StoreAppProps) {
  return (
    <StoreBaseProvider workspace={props.workspace ?? ""} basePath={props.preview ? undefined : basePath}>
      <StoreParts canWait={!props.preview}><StoreAppInner {...props} /></StoreParts>
    </StoreBaseProvider>
  );
}

function StoreAppInner({
  workspace,
  publicId,
  token,
  initialStore,
  initialProduct,
  initialCategoryId = "all",
  initialTab,
  preview,
  motionRef,
}: Omit<StoreAppProps, "basePath">) {
  const storeHref = useStoreHref();
  const isPreview = Boolean(preview);
  // A website page has no product list: a search or filter must not change its address or load one.
  const onPage = Boolean((preview ?? initialStore)?.page);
  const [loadedStore, setLoadedStore] = useState<StorePayload | null>(initialStore ?? null);
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<CatalogFilters>(EMPTY_FILTERS);
  const [urlReady, setUrlReady] = useState(false);
  const browseUrl = useRef<string | null>(null);
  const browseScroll = useRef(0);
  const browseTitle = useRef<string | null>(null);
  const pushedProduct = useRef(false);
  const onProductPath = useRef(false);
  const [categoryId, setCategoryId] = useState<string | "all">(initialCategoryId);
  const [searching, setSearching] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartReady, setCartReady] = useState(isPreview);
  const [sheet, setSheet] = useState<"cart" | "checkout" | null>(null);
  const [checkoutStep, setCheckoutStep] = useState<"details" | "summary">("details");
  const [product, setProduct] = useState<StoreProduct | null>(initialProduct ?? null);
  // The card whose sizes and colours could not be loaded. A new attempt clears it.
  const [optionsFailed, setOptionsFailed] = useState<{ id: string; reason: OptionsFailure } | null>(null);
  const [orderReceipt, setOrderReceipt] = useState<StoreOrderReceipt | null>(null);
  const [checkoutDraft] = useState(createCheckoutDraft);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [orderUnclear, setOrderUnclear] = useState(false);
  // Only a section on the page can be selected, so Edit goes back to it. The cart stays as it is.
  const editing = usePreviewEditing();
  const [wasEditing, setWasEditing] = useState(editing);
  /** Set for a home page that looks like a social profile. */
  const profile = useMemo(() => profileOf(preview ?? loadedStore), [loadedStore, preview]);
  const tabs = profile?.tabs ?? null;
  const layout = (preview ?? loadedStore)?.layout ?? null;
  const wholeStore = initialCategoryId === "all";
  const [tab, setTab] = useState<ProfileTab>(initialTab ?? (wholeStore ? "home" : "shop"));
  const [view, setView] = useState<ProfileView | null>(null);
  const [Viewer, setViewer] = useState<ComponentType<ProductViewerProps> | null>(null);
  const [viewed, setViewed] = useState<ReadonlySet<string>>(() => new Set());
  const [storyLoading, setStoryLoading] = useState<string | null>(null);
  const storyRequest = useRef<AbortController | null>(null);
  const cancelStory = useCallback(() => {
    storyRequest.current?.abort();
    storyRequest.current = null;
    setStoryLoading(null);
  }, []);
  const [arriving, setArriving] = useState(true);
  // What the address handling below compares with. It runs outside of React's rendering.
  const shownNow = useRef({ tabs, layout, tab, view });
  useEffect(() => {
    shownNow.current = { tabs, layout, tab, view };
  }, [layout, tab, tabs, view]);
  const leavingView = useRef(false);
  /** The page itself goes back, which can end after the shopper has tapped the next story. */
  const goingBack = useRef(false);
  const showTabNow = useCallback((next: ProfileTab) => {
    shownNow.current.tab = next;
    setTab(next);
  }, []);
  const showView = useCallback((next: ProfileView | null) => {
    shownNow.current.view = next;
    setView(next);
  }, []);
  if (editing !== wasEditing) {
    setWasEditing(editing);
    if (editing) {
      setProduct(null);
      setSheet(null);
      setView(null);
      setTab("home");
      setCheckoutStep("details");
      setQuery("");
      setCategoryId("all");
      setFilters(EMPTY_FILTERS);
    }
  }
  // A section picked in the editor's list can be in another tab.
  const selected = usePreviewSelected();
  const holder = tabs && selected ? tabOfSection(layout, selected) : null;
  const held = holder && `${selected} in ${holder}`;
  const [wasHeld, setWasHeld] = useState<string | null>(null);
  if (held !== wasHeld) {
    setWasHeld(held);
    if (holder) setTab(holder);
  }
  const requestSequence = useRef(0);
  const submissionIdRef = useRef<string | null>(null);
  const apiRef = useMemo(() => ({ workspace, publicId, token }), [workspace, publicId, token]);
  const workspaceKey = workspace || initialStore?.workspace || preview?.workspace || "preview";
  // The saved cart is shared by every tab, so a token link whose store has not loaded needs its own key.
  const cartStore = workspace || initialStore?.workspace || token || workspaceKey;
  const cartStorageKey = cartKey(cartStore);
  const pendingOrderKey = `postbus-store-pending-order:${cartStore}`;
  // The cart as last read from storage. It is not written back, so tabs never echo each other.
  const storedCart = useRef<CartLine[] | null>(null);
  // A receipt with an online payment survives a redirect-style gateway checkout (in-app browsers)
  // in this tab only. The gateway session is never stored; the panel re-checks status on return.
  const receiptKey = `postbus-store-receipt:${workspaceKey}`;
  const dismissReceipt = useCallback(() => {
    setOrderReceipt(null);
    try {
      sessionStorage.removeItem(receiptKey);
    } catch {
      // storage unavailable
    }
  }, [receiptKey]);
  useEffect(() => {
    if (isPreview) return;
    const task = window.setTimeout(() => {
      try {
        const saved = sessionStorage.getItem(receiptKey);
        const parsed = saved ? (JSON.parse(saved) as StoreOrderReceipt) : null;
        if (parsed?.onlinePayment?.orderId && parsed.onlinePayment.token) setOrderReceipt(parsed);
      } catch {
        dismissReceipt();
      }
    }, 0);
    return () => window.clearTimeout(task);
  }, [dismissReceipt, isPreview, receiptKey]);
  // Coupon chosen by the shopper (typed or from a ?discount= magic link), remembered per store.
  const storeCoupon = useStoreCoupon(workspaceKey);
  useInstagramClick(workspaceKey);
  const [promoDismissed, setPromoDismissed] = useState(false);
  useEffect(() => {
    if (isPreview) return;
    const read = () => {
      const params = new URLSearchParams(window.location.search);
      const nextOnProduct = window.location.pathname.includes("/products/");
      setQuery(params.get("q") ?? "");
      setCategoryId(params.get("category") ?? initialCategoryId);
      const nextFilters = { sort: params.get("sort") ?? "newest", priceMin: params.get("priceMin") ?? "", priceMax: params.get("priceMax") ?? "", inStock: params.get("inStock") === "true" };
      // Keep the same object when nothing changed so closing a product doesn't refetch the catalog.
      setFilters((current) => (JSON.stringify(current) === JSON.stringify(nextFilters) ? current : nextFilters));
      if (onProductPath.current && !nextOnProduct) {
        pushedProduct.current = false;
        setProduct(null);
        if (browseTitle.current) document.title = browseTitle.current;
        const y = browseScroll.current;
        requestAnimationFrame(() => window.scrollTo(0, y));
      }
      onProductPath.current = nextOnProduct;
      const now = shownNow.current;
      const onView = Boolean(window.history.state?.storefrontView);
      if (now.view && !onView) showView(null);
      // A story or quick view is not kept for a reload or for Forward, so its step is passed over.
      if (!now.view && onView && !leavingView.current) {
        leavingView.current = true;
        window.history.back();
      } else if (!onView) leavingView.current = false;
      if (now.tabs && !nextOnProduct) {
        const nextTab = tabOfUrl(new URL(window.location.href), now.layout, now.tabs, initialCategoryId === "all");
        if (nextTab !== now.tab) {
          showTabNow(nextTab);
          const y: unknown = window.history.state?.storefrontScroll;
          if (typeof y === "number") requestAnimationFrame(() => window.scrollTo(0, y));
          else if (window.location.hash) scrollInTab(window.location.hash.slice(1));
        }
      }
      setUrlReady(true);
    };
    const onPopState = () => {
      if (!goingBack.current) cancelStory();
      goingBack.current = false;
      read();
    };
    read();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [cancelStory, initialCategoryId, isPreview, showTabNow, showView]);
  const tabbed = Boolean(tabs);
  useEffect(() => {
    if (!urlReady || isPreview || onPage || product) return;
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({ q: query, category: categoryId === "all" ? "" : categoryId, sort: filters.sort === "newest" ? "" : filters.sort, priceMin: filters.priceMin, priceMax: filters.priceMax, inStock: filters.inStock ? "true" : "" })) {
      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    }
    if (tabbed) writeTab(url, tab, wholeStore);
    window.history.replaceState(window.history.state, "", url);
  }, [categoryId, filters, isPreview, onPage, product, query, tab, tabbed, urlReady, wholeStore]);

  const loadStore = useCallback(async () => {
    if (isPreview) return;
    setLoadError(false);
    const params = new URLSearchParams();
    if (workspace) params.set("workspace", workspace);
    if (publicId) params.set("code", publicId);
    if (token) params.set("token", token);
    try {
      const loaded = await api<StorePayload>(`/api/v1/public/store?${params}`);
      // Its tabs are known only now. Read the one in the address before the address is written again.
      const loadedTabs = profileOf(loaded)?.tabs;
      if (loadedTabs && !window.location.pathname.includes("/products/")) showTabNow(tabOfUrl(new URL(window.location.href), loaded.layout, loadedTabs, wholeStore));
      await loadParts(partsOf(loaded));
      setLoadedStore(loaded);
    } catch {
      setLoadError(true);
    }
  }, [isPreview, publicId, showTabNow, token, wholeStore, workspace]);

  useEffect(() => {
    if (preview || initialStore) return;
    const task = window.setTimeout(() => void loadStore(), 0);
    return () => window.clearTimeout(task);
  }, [initialStore, loadStore, preview]);

  const refreshCart = useCallback(async (lines: CartLine[]) => {
    if (isPreview || !lines.length) return;
    const fresh = new Map<string, StoreProduct | null>();
    await Promise.all(
      lines.filter((line) => !line.bundle).map(async ({ product: { id } }) => {
        try {
          const params = catalogParams(apiRef, 1, 1, "", "all");
          params.set("id", id);
          fresh.set(id, cartProduct(await api<StoreProduct>(`/api/v1/public/store/product?${params}`)));
        } catch (error) {
          if (isMissingProduct(error, id)) fresh.set(id, null);
        }
      })
    );
    if (fresh.size) setCart((current) => mergeRefreshedCart(current, fresh));
  }, [apiRef, isPreview]);

  useEffect(() => {
    if (isPreview) return;
    const adopt = () => {
      const lines = loadCart(cartStorageKey);
      storedCart.current = lines;
      setCart(lines);
      return lines;
    };
    const checkPendingOrder = () => setOrderUnclear(loadPendingOrder(pendingOrderKey) !== null);
    const task = window.setTimeout(() => {
      const lines = adopt();
      setCartReady(true);
      checkPendingOrder();
      void refreshCart(lines);
    }, 0);
    const onStorage = (event: StorageEvent) => {
      if (event.key === pendingOrderKey) checkPendingOrder();
      // Another tab's order empties the cart.
      if (event.key === cartStorageKey && !adopt().length) setOrderUnclear(false);
    };
    // A page kept in the back cache misses storage events while it is away.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      adopt();
      checkPendingOrder();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearTimeout(task);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("storage", onStorage);
    };
  }, [cartStorageKey, isPreview, pendingOrderKey, refreshCart]);

  const optionsFailure = product && product.id === optionsFailed?.id ? optionsFailed.reason : null;
  // Lists carry only a summary of each group, so opening a card loads its sizes and colours.
  const optionsFor = !isPreview && product?.group && !hasVariants(product) && product.id !== optionsFailed?.id ? product.id : null;
  useEffect(() => {
    if (!optionsFor) return;
    const controller = new AbortController();
    const params = catalogParams(apiRef, 1, 1, "", "all");
    params.set("id", optionsFor);
    api<StoreProductDetail>(`/api/v1/public/store/product?${params}`, { signal: controller.signal }).then(
      (full) => {
        if (!controller.signal.aborted) setProduct((card) => (card?.id === optionsFor ? { ...full, bestSeller: card.bestSeller } : card));
      },
      (error) => {
        if (!controller.signal.aborted) setOptionsFailed({ id: optionsFor, reason: isMissingProduct(error, optionsFor) ? "missing" : "error" });
      }
    );
    return () => controller.abort();
  }, [apiRef, optionsFor]);

  useEffect(() => {
    if (!cartReady || isPreview || cart === storedCart.current) return;
    saveCart(cartStorageKey, cart);
  }, [cart, cartReady, cartStorageKey, isPreview]);

  useEffect(() => {
    const modalOpen = Boolean(sheet || product || view);
    if (!modalOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [product, sheet, view]);

  useEffect(() => {
    if (isPreview) return;
    const task = window.setTimeout(() => setViewed(new Set(loadViewed(workspaceKey))), 0);
    return () => window.clearTimeout(task);
  }, [isPreview, workspaceKey]);
  useEffect(() => () => storyRequest.current?.abort(), []);

  const store = useMemo(() => {
    const current = preview ?? loadedStore;
    if (!current || !preview || preview.page) return current;
    const needle = query.trim().toLowerCase();
    const matchingCategoryIds = new Set(
      preview.categories
        .filter((category) => category.name.toLowerCase().includes(needle))
        .map((category) => category.id)
    );
    const items = preview.products.items.filter(
      (item) =>
        (categoryId === "all" || item.categoryIds?.includes(categoryId)) &&
        (!needle ||
          item.name.toLowerCase().includes(needle) ||
          cardName(item).toLowerCase().includes(needle) ||
          item.sku.toLowerCase().includes(needle) ||
          item.categoryIds?.some((id) => matchingCategoryIds.has(id)))
    ).filter((item) => (!filters.inStock || item.inStock) && (filters.priceMin === "" || item.price >= Number(filters.priceMin)) && (filters.priceMax === "" || item.price <= Number(filters.priceMax)))
      .sort((a, b) => filters.sort === "priceAsc" ? a.price - b.price : filters.sort === "priceDesc" ? b.price - a.price : filters.sort === "name" ? a.name.localeCompare(b.name) : 0);
    return { ...current, products: { ...current.products, items, total: items.length, page: 1 } };
  }, [categoryId, filters, loadedStore, preview, query]);

  const catalogPool = useMemo(() => {
    const items = [...(store?.products.items ?? []), ...(store?.products.related ?? [])];
    const map = new Map<string, StoreProduct>();
    for (const item of items) map.set(item.id, item);
    return [...map.values()];
  }, [store]);

  useEffect(() => {
    if (isPreview || onPage || !urlReady) return;
    if (requestSequence.current === 0 && !query.trim() && categoryId === "all" && JSON.stringify(filters) === JSON.stringify(EMPTY_FILTERS)) {
      requestSequence.current = 1;
      return;
    }
    const sequence = ++requestSequence.current;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const products = await api<StorePayload["products"]>(
          `/api/v1/public/store/products?${catalogParams(apiRef, 1, 24, query, categoryId, filters)}`, { signal: controller.signal }
        );
        if (sequence === requestSequence.current) {
          setLoadedStore((current) => (current ? withProducts(current, products) : current));
        }
      } catch {
        // Preserve the last usable catalog during transient network failures.
      } finally {
        if (sequence === requestSequence.current) setSearching(false);
      }
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [apiRef, categoryId, filters, isPreview, onPage, query, urlReady]);

  const seenCovers = useRef(new Set<string>());
  const visitId = useRef<string | null>(null);

  function trackEvent(
    eventType: "PRODUCT_VIEW" | "PRODUCT_CLICK" | "ADD_TO_CART" | "CART_OPENED" | "CHECKOUT_STARTED" | "PURCHASE" | "COVER_IMPRESSION" | "COVER_CLICK",
    details?: { quantity?: number; value?: number; slideId?: string },
    item?: StoreProduct
  ) {
    const names = { PRODUCT_VIEW: "view_item", PRODUCT_CLICK: "select_item", ADD_TO_CART: "add_to_cart", CART_OPENED: "view_cart", CHECKOUT_STARTED: "begin_checkout", PURCHASE: "purchase" } as const;
    if (eventType !== "PURCHASE" && eventType !== "COVER_IMPRESSION" && eventType !== "COVER_CLICK") {
      emitStoreEvent(workspaceKey, commerceEvent(names[eventType], { value: details?.value, items: item ? [{ item_id: item.id, item_name: item.name, price: item.price, quantity: details?.quantity ?? 1 }] : cart.map((line) => ({ item_id: line.product.id, item_name: line.product.name, price: line.product.price, quantity: line.quantity })) }));
    }
    if (isPreview) return;
    // Counting a visit must never stop a sale.
    try {
      visitId.current ??= tabId(`postbus-store-session:${workspaceKey}`);
      void fetch("/api/v1/public/store/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        keepalive: true,
        body: JSON.stringify({
          workspace: apiRef.workspace,
          code: apiRef.publicId,
          token: apiRef.token,
          sessionId: visitId.current,
          eventType,
          device: window.matchMedia("(max-width: 767px)").matches ? "mobile" : "desktop",
          productId: item?.id,
          ...details,
        }),
      }).catch(() => undefined);
    } catch {
      // not counted
    }
  }

  function closeProduct() {
    setProduct(null);
    if (isPreview) return;
    if (store) document.title = browseTitle.current ?? `${store.seoTitle || `${store.storeName} · Shop`} · PostBus`;
    const y = browseScroll.current;
    if (pushedProduct.current) {
      pushedProduct.current = false;
      onProductPath.current = false;
      goingBack.current = true;
      window.history.back();
    } else if (window.location.pathname.includes("/products/")) {
      onProductPath.current = false;
      window.history.replaceState(window.history.state, "", browseUrl.current ?? storeHref(`/store/${workspaceKey}`));
    }
    requestAnimationFrame(() => window.scrollTo(0, y));
  }

  /** `counted` when this opening was already recorded. */
  function openProduct(next: StoreProduct, { counted = false } = {}) {
    // The same card again, say from the cart: keep the size already chosen.
    if (next.group && product?.group?.id === next.group.id) return;
    if (!isPreview && !product) {
      browseScroll.current = window.scrollY;
      // Checkout closes a product but leaves its address, which is not the list to go back to.
      if (!window.location.pathname.includes("/products/")) {
        browseUrl.current = window.location.href;
        browseTitle.current = document.title;
      }
    }
    cancelStory();
    setArriving(false);
    setOptionsFailed(null);
    setProduct(next);
    showAddress(next);
    // A product without an address of its own.
    if (view && shownNow.current.view) closeView();
    if (counted) return;
    trackEvent("PRODUCT_CLICK", undefined, next);
    trackEvent("PRODUCT_VIEW", undefined, next);
  }

  /** Replaces the address when a product is already open, so Back always returns to the list. */
  function showAddress(next: StoreProduct) {
    if (!isPreview && store) document.title = `${next.name} · ${store.storeName} · PostBus`;
    if (!isPreview && next.slug && !window.location.pathname.endsWith(`/products/${next.slug}`)) {
      const url = storeHref(`/store/${workspaceKey}/products/${next.slug}`);
      if (view) {
        // The product takes the viewer's step, so Back returns to the photo or category behind it.
        window.history.replaceState({ storefrontProduct: next.slug }, "", url);
        pushedProduct.current = true;
        showView(null);
      } else if (product || window.location.pathname.includes("/products/")) window.history.replaceState({ storefrontProduct: next.slug }, "", url);
      else {
        window.history.pushState({ storefrontProduct: next.slug }, "", url);
        pushedProduct.current = true;
      }
      onProductPath.current = true;
    }
  }

  /**
   * Opens a tab and gives it a step in the browser's history. `at` is what to scroll to there. `fresh` when the list in
   * it is about to change. From a product or the viewer it takes over their step.
   */
  function showTab(next: ProfileTab, { at, fresh = false }: { at?: string; fresh?: boolean } = {}) {
    cancelStory();
    if (isPreview) {
      setProduct(null);
      setView(null);
      setTab(next);
      scrollInTab(at);
      return;
    }
    const now = shownNow.current;
    const onProduct = window.location.pathname.includes("/products/");
    if (onProduct && product && next === now.tab && !fresh) {
      closeProduct();
      return;
    }
    const url = new URL(onProduct ? browseUrl.current ?? storeHref(`/store/${workspaceKey}`) : window.location.href, window.location.href);
    url.hash = "";
    writeTab(url, next, wholeStore);
    if (onProduct || now.view) {
      window.history.replaceState(stepState(), "", url);
      if (onProduct && browseTitle.current) document.title = browseTitle.current;
      pushedProduct.current = false;
      onProductPath.current = false;
    } else if (next !== now.tab) {
      // Back returns to where the shopper was in this tab.
      window.history.replaceState({ ...window.history.state, storefrontScroll: window.scrollY }, "");
      window.history.pushState(stepState(), "", url);
    }
    setProduct(null);
    showView(null);
    showTabNow(next);
    scrollInTab(at);
  }

  /** A category's products, on the page where the whole list is. */
  function seeCategory(id: string) {
    if (tabs) showTab("shop", { at: "all-products", fresh: true });
    else {
      cancelStory();
      if (shownNow.current.view && !isPreview) window.history.replaceState(stepState(), "", window.location.href);
      showView(null);
      scrollInTab("all-products");
    }
    setQuery("");
    setFilters((current) => ({ ...EMPTY_FILTERS, sort: current.sort }));
    setCategoryId(id);
  }

  function openView(next: ProfileView, viewer: ComponentType<ProductViewerProps>, from: HTMLElement) {
    // Some browsers don't focus a link that is tapped, and closing returns to what has the focus.
    from.focus({ preventScroll: true });
    setViewer(() => viewer);
    if (!isPreview) window.history.pushState({ ...stepState(), storefrontView: true }, "");
    showView(next);
  }

  function closeView() {
    showView(null);
    if (isPreview || !window.history.state?.storefrontView) return;
    goingBack.current = true;
    window.history.back();
  }

  async function openStory(category: StoreCategory, from: HTMLElement) {
    if (storyLoading === category.id) return;
    cancelStory();
    const request = new AbortController();
    storyRequest.current = request;
    setStoryLoading(category.id);
    let timer = 0;
    let items: StoreProduct[] = [];
    let viewer: ComponentType<ProductViewerProps> | null = null;
    try {
      const products = preview
        ? preview.products.items.filter((item) => item.categoryIds?.includes(category.id))
        : api<StorePayload["products"]>(`/api/v1/public/store/products?${catalogParams(apiRef, 1, STORY_READ, "", category.id)}`, { signal: request.signal }).then((list) => list.items);
      const late = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error("late")), STORY_WAIT_MS); });
      const [found, loaded] = await Promise.race([Promise.all([products, loadViewer()]), late]);
      items = storyItems(found);
      viewer = loaded;
    } catch {
      // The category page shows the same products.
    } finally {
      window.clearTimeout(timer);
    }
    // The shopper went on to something else.
    if (storyRequest.current !== request) return;
    cancelStory();
    if (!viewer || !items.length) {
      seeCategory(category.id);
      return;
    }
    const seen = new Set(viewed).add(category.id);
    setViewed(seen);
    if (!isPreview) saveViewed(workspaceKey, seen);
    openView({ kind: "story", category, items, index: 0 }, viewer, from);
  }

  async function openQuickView(items: StoreProduct[], index: number, from: HTMLElement) {
    cancelStory();
    const request = new AbortController();
    storyRequest.current = request;
    const viewer = await loadViewer().catch(() => null);
    if (storyRequest.current !== request) return;
    storyRequest.current = null;
    if (!viewer) {
      openProduct(items[index]);
      return;
    }
    openView({ kind: "quick", items, index }, viewer, from);
    trackEvent("PRODUCT_CLICK", undefined, items[index]);
    trackEvent("PRODUCT_VIEW", undefined, items[index]);
  }

  /** Links to a part of this page open the tab it is in. */
  function onLinkClick(event: MouseEvent) {
    if (!tabs || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href*='#']") : null;
    if (!anchor || anchor.target === "_blank") return;
    const url = new URL(anchor.href, window.location.href);
    const home = new URL(storeHref(`/store/${workspaceKey}`), window.location.href);
    const here = anchor.getAttribute("href")!.startsWith("#") || url.pathname === window.location.pathname || ((isPreview || product) && url.pathname === home.pathname);
    const inStore = here && url.origin === window.location.origin;
    // What is on every tab is still not there while a product is open.
    const holder = !inStore ? null : tabOfHash(layout, url.hash) ?? (product && isAboveTabs(layout, url.hash) ? tab : null);
    if (!holder) return;
    event.preventDefault();
    if (tabOfHash(layout, url.hash) === "shop") setCategoryId("all");
    showTab(holder, { at: decodeURIComponent(url.hash.slice(1)), fresh: true });
  }

  function chooseVariant(variant: StoreVariant) {
    if (!product || !hasVariants(product)) return;
    const next = selectVariant(product, variant);
    setProduct(next);
    showAddress(next);
  }

  function closeSheet() {
    setSheet(null);
    setSubmitError(null);
    setCheckoutStep("details");
  }

  /** A card with sizes or colours opens the product to choose. Only the product page adds, and it sends one exact variant. */
  function openedToChoose(next: StoreProduct) {
    if (!next.group) return false;
    if (submitting) return true;
    closeSheet();
    openProduct(next);
    return true;
  }

  function openCart() {
    cancelStory();
    setSheet("cart");
    trackEvent("CART_OPENED", { value: cart.reduce((sum, line) => sum + line.product.price * line.quantity, 0) });
    void refreshCart(cart);
  }

  function addToCart(next: StoreProduct) {
    if (openedToChoose(next) || !next.inStock) return;
    trackEvent("ADD_TO_CART", { quantity: 1, value: next.price }, next);
    setCart((current) => {
      const existing = current.find((line) => line.product.id === next.id);
      if (!existing) return [...current, { product: next, quantity: 1 }];
      const quantity = Math.min(next.onHand, existing.quantity + 1);
      return current.map((line) => (line.product.id === next.id ? { ...line, product: next, quantity } : line));
    });
  }

  function buyNow(next: StoreProduct) {
    if (openedToChoose(next) || !next.inStock) return;
    const inCart = cart.some((line) => line.product.id === next.id);
    if (!inCart) addToCart(next);
    setSheet("cart");
    trackEvent("CART_OPENED", { value: cart.reduce((sum, line) => sum + line.product.price * line.quantity, 0) + (inCart ? 0 : next.price) });
  }

  function addBundle(bundle: StoreBundle) {
    emitStoreEvent(workspaceKey, commerceEvent("add_bundle", { value: bundle.total, items: bundle.components.map((item) => ({ item_id: item.product.id, item_name: item.product.name, price: item.product.price, quantity: item.quantity })) }));
    const next = bundleCartLine(bundle);
    setCart((current) => {
      const existing = current.find((line) => line.product.id === next.product.id);
      if (existing) return current.map((line) => line === existing ? { ...next, quantity: Math.min(next.product.onHand, line.quantity + 1) } : line);
      return [...current, next];
    });
  }

  function submissionId() {
    if (submissionIdRef.current) return submissionIdRef.current;
    submissionIdRef.current = tabId(`postbus-store-submit:${workspaceKey}`);
    return submissionIdRef.current;
  }

  /** The next order is a new one: it gets its own id, so the server does not answer with the earlier order. */
  function forgetPendingOrder() {
    storePendingOrder(pendingOrderKey, null);
    submissionIdRef.current = null;
    try {
      sessionStorage.removeItem(`postbus-store-submit:${workspaceKey}`);
    } catch {}
    setOrderUnclear(false);
  }

  function remove(productId: string) {
    if (cart.every((line) => line.product.id === productId)) forgetPendingOrder();
    setCart((current) => current.filter((line) => line.product.id !== productId));
  }

  function decrease(productId: string) {
    const item = cart.find((line) => line.product.id === productId);
    if (item) emitStoreEvent(workspaceKey, commerceEvent("remove_from_cart", { value: item.product.price, items: [{ item_id: productId, item_name: item.product.name, price: item.product.price, quantity: 1 }] }));
    if (cart.length === 1 && item?.quantity === 1) forgetPendingOrder();
    setCart((current) =>
      current
        .map((line) => (line.product.id === productId ? { ...line, quantity: line.quantity - 1 } : line))
        .filter((line) => line.quantity > 0)
    );
  }

  async function loadMore() {
    if (!store || isPreview || searching) return;
    const sequence = requestSequence.current;
    setSearching(true);
    try {
      const products = await api<StorePayload["products"]>(
        `/api/v1/public/store/products?${catalogParams(
          apiRef,
          store.products.page + 1,
          store.products.pageSize,
          query,
          categoryId,
          filters
        )}`
      );
      if (sequence !== requestSequence.current) return;
      setLoadedStore((current) =>
        current
          ? withProducts(current, { ...products, items: [...current.products.items, ...products.items] })
          : current
      );
    } catch {
      setSubmitError("Could not load more products. Please try again.");
    } finally {
      setSearching(false);
    }
  }

  const root = useRef<HTMLDivElement>(null);
  const motion = (store?.marketplace && store.layout?.motion) || "off";
  const shownMotion = useMotionLevel(motion);
  const shownSections = store?.page ? store.page.content.sections : store?.layout?.sections ?? [];
  const contentKey = product ? `product:${product.group?.id ?? product.id}` : `${store?.page?.slug ?? "home"}:${shownSections.filter((section) => section.visible).map((section) => section.id).join()}`;
  // What comes next may need more than this page: in an editor anything, for a shopper the store behind an opened product.
  useEffect(() => {
    void loadParts(isPreview ? undefined : store ? partsOf(store) : []);
  }, [isPreview, store]);

  if (loadError) {
    return (
      <div className="flex min-h-[70dvh] items-center justify-center px-6 text-center">
        <div>
          <p className="text-xl font-bold">Something went wrong</p>
          <p className="mt-2 text-sm text-zinc-500">The store could not be loaded. Please try again.</p>
          <Button type="button" className="mt-5" onClick={() => void loadStore()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  if (!store) return <StoreSkeleton />;

  if (!store.published && !isPreview) {
    return (
      <div className="flex min-h-[70dvh] items-center justify-center px-6 text-center">
        <div>
          <p className="text-xl font-bold">{store.storeName}</p>
          <p className="mt-2 text-sm text-zinc-500">Store temporarily unavailable.</p>
        </div>
      </div>
    );
  }

  // Stays through the order screen, so that nothing arrives a second time after it.
  const arrivals = motion === "off" ? null : <StoreArrivals root={root} level={motion} contentKey={contentKey} handle={motionRef} />;

  if (orderReceipt) {
    return <>{arrivals}<StoreOrderSuccess receipt={orderReceipt} onContinue={dismissReceipt} payment={{ apiRef, storeName: store.storeName, accent: store.accentColor }} />{store.marketplace ? <StoreTracking workspace={workspaceKey} config={store.tracking} preview={isPreview} /> : null}</>;
  }

  const dark = darkStore(store);
  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  const total = cart.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
  const recommendations = pickStoreRecommendations(
    catalogPool,
    cart,
    cart.flatMap((line) => line.product.crossSellIds ?? []),
    { limit: 3 }
  );
  const related = pickStoreRecommendations(
    catalogPool,
    cart,
    product?.upsellIds ?? [],
    { categoryIds: product?.categoryIds, excludeId: product?.id, limit: 8 }
  );

  const bannerCoupon = storeCoupon.coupon?.label
    ? { code: storeCoupon.coupon.code, label: storeCoupon.coupon.label, description: null }
    : store.promo && !storeCoupon.skipAuto
      ? { code: store.promo.code, label: store.promo.label, description: store.promo.description }
      : null;

  const quantityOf = (id: string) => cart.find((line) => line.product.id === id)?.quantity ?? 0;
  const productTotal = store.productTotal ?? (preview ?? (wholeStore ? store : null))?.products.total ?? null;

  return (
    <>
    {arrivals}
    <MotionContext value={shownMotion}>
    <div ref={root} onClickCapture={tabs ? onLinkClick : undefined} className={store.marketplace ? marketStyles.store : undefined} data-motion={shownMotion === "off" ? undefined : shownMotion} {...storeThemeAttributes(store, dark)} style={store.marketplace ? { ...storeThemeVars(store, dark), paddingBottom: product ? 0 : count ? 80 : 0 } as CSSProperties : undefined}>
      {storeCoupon.notice?.tone === "error" ? (
        <div role="alert" className="flex items-center justify-center gap-2 bg-zinc-900 px-4 py-2 text-center text-xs text-white sm:text-sm">
          <span>{storeCoupon.notice.text}</span>
          <button type="button" className="underline underline-offset-2" onClick={storeCoupon.dismissNotice}>Dismiss</button>
        </div>
      ) : bannerCoupon && !promoDismissed && !product ? (
        <CouponBanner {...bannerCoupon} accentColor={store.accentColor} textColor={dark ? contrastText(store.accentColor) : undefined} onDismiss={() => setPromoDismissed(true)} />
      ) : null}
      {store.marketplace ? <MarketplaceHome store={store} cart={cart} query={query} categoryId={categoryId} searching={searching} filters={filters} onFilters={setFilters} onSearch={isPreview ? (event) => event.preventDefault() : undefined} profile={profile && {
        tabs, tab, productTotal, arriving, viewed, loading: storyLoading,
        onTab: (next, at) => {
          // Shop is the whole list. A category is left by opening it again.
          if (next === "shop") setCategoryId("all");
          showTab(next, { at, fresh: next === "shop" && categoryId !== "all" });
        },
        onCategory: seeCategory,
        onHome: () => {
          showTab("home", { fresh: true });
          setQuery("");
          setFilters(EMPTY_FILTERS);
          setCategoryId("all");
          window.scrollTo({ top: 0, behavior: "smooth" });
        },
        onStory: (category, from) => void openStory(category, from),
        onQuickView: (items, index, from) => void openQuickView(items, index, from),
      }} onQueryChange={(value) => { cancelStory(); setQuery(value); if (tabs && value.trim()) { showTab("shop", { at: TAB_ROW_TOP, fresh: true }); return; } if (product && !onPage) { pushedProduct.current = false; onProductPath.current = false; setProduct(null); } }} onCategoryChange={setCategoryId} onOpenCart={openCart} onOpenProduct={openProduct} onAdd={addToCart} onDecrease={decrease} onLoadMore={() => void loadMore()} onBundle={addBundle} onHome={closeProduct} onCoverEvent={(type, slideId) => {
          if (type === "COVER_IMPRESSION") {
            if (seenCovers.current.has(slideId)) return;
            seenCovers.current.add(slideId);
          }
          trackEvent(type, { slideId });
        }} detail={product ? <MarketplaceProduct key={product.group?.id ?? product.id} product={product} accent={store.layout?.tokens.accent ?? store.accentColor} optionsFailure={optionsFailure} onRetryOptions={() => setOptionsFailed(null)} onSelectVariant={chooseVariant} quantity={cart.find((line) => line.product.id === product.id)?.quantity ?? 0} cartQuantity={(id) => cart.find((line) => line.product.id === id)?.quantity ?? 0} related={related} categories={store.categories} pageConfig={store.layout?.productPage} workspace={isPreview ? undefined : workspaceKey} linkRef={apiRef} preview={isPreview} onBack={closeProduct} onAdd={addToCart} onDecrease={decrease} onOpenProduct={openProduct} onBuyNow={buyNow} /> : undefined} /> : <StoreHome
        store={store}
        cart={cart}
        query={query}
        categoryId={categoryId}
        searching={searching}
        onQueryChange={setQuery}
        onCategoryChange={setCategoryId}
        onOpenCart={openCart}
        onOpenProduct={openProduct}
        onAdd={addToCart}
        onDecrease={decrease}
        onLoadMore={() => void loadMore()}
        onCoverEvent={(type, slideId) => {
          if (type === "COVER_IMPRESSION") {
            if (seenCovers.current.has(slideId)) return;
            seenCovers.current.add(slideId);
          }
          trackEvent(type, { slideId });
        }}
      />}

      {count > 0 && !sheet && !product ? (
        <div className={marketStyles.light}><div className="fixed inset-x-0 bottom-0 z-40 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4 lg:inset-x-auto lg:bottom-5 lg:right-6 lg:w-[22rem] lg:px-0 lg:pb-0">
          <button
            type="button"
            className="mx-auto flex h-12 w-full max-w-xl items-center gap-2 rounded-2xl bg-white px-2 text-left shadow-[0_12px_40px_rgba(0,0,0,0.22)] ring-1 ring-zinc-200 transition active:scale-[0.99] sm:h-14 sm:gap-3 sm:px-3 lg:mx-0 lg:max-w-none"
            onClick={openCart}
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl text-white sm:size-11" style={onAccent(store.accentColor)}>
              <ShoppingBag className="size-4 sm:size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11px] text-zinc-500 sm:text-xs">{count} {count === 1 ? "item" : "items"}</span>
              <span className="block truncate text-sm font-bold sm:text-base">{formatStorePrice(total)}</span>
            </span>
            <span className="shrink-0 rounded-xl px-2.5 py-2 text-xs font-bold text-white sm:px-4 sm:py-2.5 sm:text-sm" style={onAccent(store.accentColor)}>
              Cart
            </span>
          </button>
        </div></div>
      ) : null}

      {product && !store.marketplace ? (
        <ProductDetailSheet
          product={product}
          quantity={cart.find((line) => line.product.id === product.id)?.quantity ?? 0}
          accent={store.accentColor}
          related={related}
          cart={cart}
          onClose={closeProduct}
          onAdd={addToCart}
          onDecrease={decrease}
          onOpenProduct={openProduct}
          optionsFailure={optionsFailure}
          onRetryOptions={() => setOptionsFailed(null)}
          onSelectVariant={chooseVariant}
        />
      ) : null}

      {view && Viewer ? (
        <Viewer view={view} quantity={quantityOf} onAdd={addToCart} onDecrease={decrease}
          productHref={(item) => (item.slug ? storeHref(`/store/${workspaceKey}/products/${item.slug}`) : undefined)}
          onDetails={(item) => openProduct(item, { counted: view.kind === "quick" && item.id === view.items[view.index].id })}
          categoryHref={view.kind === "story" ? storeHref(`/store/${workspaceKey}/category/${view.category.slug}`) : ""}
          onSeeAll={() => { if (view.kind === "story") seeCategory(view.category.id); }}
          onClose={closeView} />
      ) : null}

      {sheet ? (
        <div className={marketStyles.light}><CartSheet
          onUngroup={(id) => setCart((current) => ungroupBundle(current, id))}
          cart={cart}
          accent={store.accentColor}
          checkout={sheet === "checkout"}
          recommendations={recommendations}
          suggestions={trendingProducts([...(store.products.bestSellers ?? []), ...(store.products.featured ?? []), ...catalogPool])}
          orderUnclear={orderUnclear && !submitting}
          onOrderAnyway={forgetPendingOrder}
          delivery={store.delivery}
          coupon={Boolean(storeCoupon.coupon || (store.promo && !storeCoupon.skipAuto))}
          checkoutForm={
            <CheckoutForm
              apiRef={apiRef}
              workspace={workspaceKey}
              accent={store.accentColor}
              preview={isPreview}
              cart={cart}
              submitting={submitting}
              error={submitError}
              step={checkoutStep}
              onStepChange={setCheckoutStep}
              couponCode={storeCoupon.coupon?.code ?? null}
              skipAutoCoupon={storeCoupon.skipAuto}
              onCouponApply={(code) => {
                storeCoupon.skipAutomatic(false);
                storeCoupon.apply(code, null);
              }}
              onCouponRemove={(automatic) => (automatic ? storeCoupon.skipAutomatic(true) : storeCoupon.clear())}
              draft={checkoutDraft}
              catalog={catalogPool}
              onAdd={addToCart}
              delivery={store.delivery}
              onlinePayment={Boolean(store.onlinePayment)}
              onlinePaymentProvider={store.onlinePaymentProvider ?? null}
              onSubmit={async ({ amountDueNow, ...values }) => {
                const path = publicOrderLinkApiPath(apiRef, "submit");
                if (!path) {
                  setSubmitError("This store link is not valid.");
                  return;
                }
                setSubmitting(true);
                setSubmitError(null);
                const earlier = loadPendingOrder(pendingOrderKey);
                let sentAt: number | null = null;
                try {
                  const body = JSON.stringify({
                    ...values,
                    clientRequestId: submissionId(),
                    ...cartRequest(cart),
                    couponCode: storeCoupon.coupon?.code ?? null,
                    skipAutoCoupon: storeCoupon.skipAuto,
                    instagramClick: readInstagramClick(workspaceKey),
                    ...onlinePaymentFields(Boolean(store.onlinePayment), amountDueNow, window.location.href),
                  });
                  sentAt = Date.now();
                  storePendingOrder(pendingOrderKey, sentAt);
                  const result = await api<{
                    status: string;
                    orderId?: string;
                    items?: Array<{ productId: string; name: string; unitPrice: number; quantity: number }>;
                    orderNumber?: string | null;
                    total?: number;
                    advanceAmount?: number;
                    codAmount?: number;
                    paymentMethod?: string;
                    returnPolicy?: string;
                    /** Missing when a repeated submit answers with an order saved before delivery charges. */
                    delivery?: { charge: number; codFee: number };
                    onlinePayment?: OnlinePaymentHandle;
                  }>(path, {
                    method: "POST",
                    body,
                  });
                  sentAt = null;
                  forgetPendingOrder();
                  if (values.saveAddress) rememberBuyerPhone(workspaceKey, extractIndiaMobileDigits(values.phone));
                  checkoutDraft.clear();
                  setCart([]);
                  setSheet(null);
                  setCheckoutStep("details");
                  // A coupon is used once per order; the next visit starts clean.
                  storeCoupon.clear();
                  storeCoupon.skipAutomatic(false);
                  const charged = result.delivery;
                  const receipt: StoreOrderReceipt = {
                    orderNumber: result.orderNumber ?? "",
                    total: Number(result.total ?? 0),
                    advanceAmount: Number(result.advanceAmount ?? 0),
                    codAmount: Number(result.codAmount ?? 0),
                    paymentMethod: result.paymentMethod ?? "Prepaid",
                    returnPolicy: result.returnPolicy ?? summarizeReturnPolicy(cart.map((line) => line.product.returnAvailable !== false)).label,
                    delivery: charged && (charged.charge > 0 || (store.delivery?.charge ?? 0) > 0) ? charged.charge : undefined,
                    codFee: charged?.codFee || undefined,
                    onlinePayment: result.onlinePayment ?? null,
                    customer: { name: values.customerName, phone: extractIndiaMobileDigits(values.phone) ?? values.phone },
                  };
                  setOrderReceipt(receipt);
                  if (receipt.onlinePayment) {
                    try {
                      sessionStorage.setItem(receiptKey, JSON.stringify({ ...receipt, onlinePayment: { ...receipt.onlinePayment, session: null, error: null } }));
                    } catch {
                      // storage unavailable: the receipt still shows in this page view
                    }
                  }
                  if (result.orderId) emitStoreEvent(workspaceKey, commerceEvent("purchase", { eventId: `order:${result.orderId}`, transactionId: result.orderId, value: Number(result.total ?? 0), items: result.items?.map((item) => ({ item_id: item.productId, item_name: item.name, price: item.unitPrice, quantity: item.quantity })) }));
                  trackEvent("PURCHASE", { value: Number(result.total ?? 0) });
                } catch (error) {
                  if (sentAt !== null) {
                    // A refusal answers only this attempt, so an earlier unanswered order keeps its warning.
                    const unanswered = provesNoOrder(error) ? earlier : sentAt;
                    storePendingOrder(pendingOrderKey, unanswered);
                    setOrderUnclear(unanswered !== null);
                  }
                  setSubmitError(error instanceof Error ? error.message : "Could not submit this order. Please try again.");
                } finally {
                  setSubmitting(false);
                }
              }}
            />
          }
          checkoutStep={checkoutStep}
          onClose={closeSheet}
          onCheckout={() => {
            setProduct(null);
            setCheckoutStep("details");
            setSheet("checkout");
            trackEvent("CHECKOUT_STARTED", { value: total });
          }}
          onBack={() => {
            setCheckoutStep("details");
            setSheet("cart");
          }}
          onAdd={addToCart}
          onDecrease={decrease}
          onRemove={remove}
        /></div>
      ) : null}
      {store.marketplace ? <StoreTracking workspace={workspaceKey} config={store.tracking} preview={isPreview} /> : null}
    </div>
    </MotionContext>
    </>
  );
}
