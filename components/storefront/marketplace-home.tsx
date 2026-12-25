"use client";

import { useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Banknote, ChevronRight, Grid2X2, Plus, RotateCcw, Search, ShoppingBag, SlidersHorizontal, Truck, Wallet, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { CoverHero } from "./cover-hero";
import { ProductRow, ProductTile, Rail, TallCards } from "./marketplace-tile";
import { PlainImage, StoreImage } from "./store-image";
import { StorefrontFooter } from "./storefront-footer";
import type { CartLine, StorePayload, StoreProduct, StoreBundle, StoreCategory } from "./store-types";
import { comparedPhotos, heroPhotos, lookPoints, mosaicTiles, shownWords, storySteps, stripPhotos, type PhotoLinks, type ProductActions } from "./premium-content";
import { AUTO_PRODUCTS } from "@/modules/storefront/layout/premium";
import { defaultSections, type LayoutSection, type MenuLink } from "@/modules/storefront/layout/schema";
import { Action, AnnouncementBar, CountdownSection, HeroSplit, HeroStatement, MobileTabBar, ProfileTabs, PromoBannerSection, RichTextSection, SectionHead, TestimonialsSection, TrustBadgesSection, VideoShoppingSection, ViewAllPill, WhatsAppFloat, type ActionTarget, type HeroHeading } from "./store-sections";
import { PreviewMark, usePreviewEditing } from "./preview-mark";
import { homeFeatured, sectionContent } from "./section-content";
import { profileParts, type ProfilePage, type ProfileTab } from "./profile";
import { BeforeAfter, CategoriesTab, ContactTab, FestiveCountdown, HeroDuo, HeroMoving, HeroProfile, PhotoSection, PhotoStrip, ProductSpotlight, ProfilePanel, ProfileTabRow, ScrollingWords, ShopLook, StorySection, StorySteps, TileMosaic } from "./store-parts";
import { ContactDetailsSection, FaqSection, ImageTextSection } from "./page-sections";
import { pageHeadingFromHero, pageSlugFromHref } from "@/modules/storefront/pages/content";
import { formatStorePrice } from "@/modules/storefront/pricing";
import { cardIds, cardInStock, cardName, collapseGroups, priceLabel } from "@/modules/storefront/variants";
import s from "./marketplace.module.css";
import { useStoreHref } from "./store-base";

const DEFAULT_SECTIONS = defaultSections();

export type CatalogFilters = { sort: string; priceMin: string; priceMax: string; inStock: boolean };
export const EMPTY_FILTERS: CatalogFilters = { sort: "newest", priceMin: "", priceMax: "", inStock: false };

function scrollToFooter() {
  document.querySelector("footer")?.scrollIntoView({ behavior: "smooth" });
}

function scrollToCatalog() {
  document.getElementById("all-products")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const CATEGORY_SIZES = {
  tiles: "(max-width: 599px) 30vw, 160px",
  round: "112px",
  photo: "(max-width: 759px) 46vw, 340px",
  mosaic: "(max-width: 759px) 46vw, 560px",
};
/** The first tile of a mosaic is as wide as a phone. */
const FIRST_MOSAIC_SIZES = "(max-width: 759px) 94vw, 560px";

/** Rows of a photo grid on the home page. */
const PHOTO_ROWS = 3;

/** How many photos of the first product list or category grid load at once, when nothing pictured comes before it. */
const FIRST_PHOTOS = 4;

const isPhotoHero = (style: LayoutSection<"hero">["settings"]["style"]) => style === "moving" || style === "duo";

/** Promises the shopper can rely on, derived only from what the catalog actually offers. */
function storePromises(products: StoreProduct[]) {
  const items: Array<{ icon: ReactNode; title: string; body: string }> = [
    { icon: <Truck size={18} />, title: "Delivery across India", body: "Shipped by India Post with tracking" },
  ];
  if (products.some((p) => p.codEnabled)) items.push({ icon: <Banknote size={18} />, title: "Cash on delivery", body: "Pay when your parcel arrives" });
  if (products.some((p) => p.prepaidEnabled)) items.push({ icon: <Wallet size={18} />, title: "Prepaid orders", body: "Pay before dispatch and skip the cash" });
  if (products.some((p) => p.returnAvailable !== false)) items.push({ icon: <RotateCcw size={18} />, title: "Returns accepted", body: "On items marked returnable" });
  return items.slice(0, 4);
}

function StoreIntro({ store, pictures, ownImage, onImageFail, copy, shop, browseCategories, heading: Heading = "h1" }: { store: StorePayload; pictures: string[]; /** A page's own image, instead of product photos. */ ownImage?: string; onImageFail: () => void; copy: { title: string; subtitle: string; ctaLabel: string }; shop: ActionTarget; browseCategories?: ActionTarget; heading?: HeroHeading }) {
  const tagline = copy.subtitle || store.seoDescription || store.footer?.brand?.tagline || `Order directly from ${store.storeName} and get it delivered to your door.`;
  return (
    <section className={s.intro} aria-labelledby="store-title">
      <div className={s.introCopy}>
        {store.logoUrl ? <span className={s.introLogo}><StoreImage src={store.logoUrl} alt="" sizes="64px" preload /></span> : null}
        <Heading id="store-title">{copy.title || store.storeName}</Heading>
        <p>{tagline}</p>
        <div className={s.introActions}>
          <Action to={shop} className={s.primary}>{copy.ctaLabel || "Shop all products"}</Action>
          {browseCategories ? <Action to={browseCategories} className={s.ghost}>Browse categories</Action> : null}
        </div>
      </div>
      {ownImage ? (
        <div className={s.introShowcase} data-count={1} aria-hidden>
          <span><PlainImage src={ownImage} className="absolute inset-0 size-full object-cover" onFail={onImageFail} /></span>
        </div>
      ) : pictures.length ? (
        <div className={s.introShowcase} data-count={pictures.length} aria-hidden>
          {pictures.map((src, i) => <span key={i}><StoreImage src={src} alt="" sizes="(max-width: 899px) 30vw, 260px" preload /></span>)}
        </div>
      ) : null}
    </section>
  );
}

export function MarketplaceHome({ store, cart, query, categoryId, searching, filters, onFilters, onQueryChange, onCategoryChange, onOpenCart, onOpenProduct, onAdd, onDecrease, onLoadMore, onBundle, detail, onHome, onSearch, onCoverEvent, profile = null }: {
  store: StorePayload; cart: CartLine[]; query: string; categoryId: string; searching: boolean;
  filters: CatalogFilters; onFilters: (filters: CatalogFilters) => void; onQueryChange: (q: string) => void;
  onCategoryChange: (id: string) => void; onOpenCart: () => void; onOpenProduct: (product: StoreProduct) => void;
  onAdd: (product: StoreProduct) => void; onDecrease: (id: string) => void; onLoadMore: () => void; onBundle: (bundle: StoreBundle) => void;
  detail?: ReactNode; onHome?: () => void;
  /** Runs before a search on a page leaves for the store home. */
  onSearch?: (event: FormEvent) => void;
  onCoverEvent?: (type: "COVER_IMPRESSION" | "COVER_CLICK", slideId: string) => void;
  /** Set for a home page that looks like a social profile. */
  profile?: ProfilePage | null;
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [failedImage, setFailedImage] = useState("");
  const editing = usePreviewEditing();
  if (editing && filtersOpen) setFiltersOpen(false);
  /** The website page shown instead of the home page. */
  const page = store.page?.content ?? null;
  const quantities = useMemo(() => new Map(cart.map((line) => [line.product.id, line.quantity])), [cart]);
  const cartCount = cart.reduce((n, l) => n + l.quantity, 0);
  // A page shows its own picks. The store-wide list belongs to the home page.
  const featured = useMemo(() => {
    if (!page) return homeFeatured(store);
    const picks = page.sections.find((section) => section.visible && section.type === "featured_products");
    return (picks && store.sectionProducts?.[picks.id]) ?? [];
  }, [page, store]);
  const featuredIds = new Set(featured.flatMap(cardIds));
  const best = (store.products.bestSellers ?? []).filter((p) => !featuredIds.has(p.id)).slice(0, 10);
  const filtered = filters.priceMin !== "" || filters.priceMax !== "" || filters.inStock;
  const home = !query && categoryId === "all" && !filtered;
  const promises = useMemo(() => storePromises([...store.products.items, ...featured, ...best]), [store.products.items, featured, best]);
  const storeHref = useStoreHref();
  const productHref = (product: StoreProduct) => (product.slug ? storeHref(`/store/${store.workspace}/products/${product.slug}`) : undefined);
  const card = (product: StoreProduct, options: { wide?: boolean; tall?: boolean; sizes?: string; preload?: boolean } = {}) => (
    <ProductTile {...options} key={product.id} product={product} href={productHref(product)} quantity={quantities.get(product.id) ?? 0} onOpen={() => onOpenProduct(product)} onAdd={() => onAdd(product)} onDecrease={() => onDecrease(product.id)} />
  );
  const cards = (items: StoreProduct[], first = false) => items.map((product, index) => card(product, { preload: first && index < FIRST_PHOTOS }));
  const row = (label: string, items: StoreProduct[], first: boolean, Row: typeof ProductRow | typeof TallCards = ProductRow) => (
    <Row label={label} items={items} card={(product, options) => card(product, { ...options, preload: first && items.indexOf(product) < FIRST_PHOTOS })} />
  );
  /** One or two products would leave a grid half empty. */
  const productGrid = (label: string, items: StoreProduct[], first: boolean) => (items.length < 3 ? row(label, items, first) : <div className={s.grid}>{cards(items, first)}</div>);
  const resetAll = () => { onFilters(EMPTY_FILTERS); onQueryChange(""); onCategoryChange("all"); };
  const tabs = profile?.tabs ?? null;
  const openShop = () => (tabs ? profile!.onTab("shop", "all-products") : scrollToCatalog());
  const pickCategory = (id: string) => { if (tabs) { profile!.onCategory(id); return; } onCategoryChange(id); requestAnimationFrame(scrollToCatalog); };
  const filterFields = (
    <div className={s.filterFields}>
      <fieldset className={s.priceRange}>
        <legend>Price (₹)</legend>
        <label><span className="sr-only">Minimum price</span><input type="number" min="0" inputMode="numeric" value={filters.priceMin} onChange={(e) => onFilters({ ...filters, priceMin: e.target.value })} placeholder="Min" /></label>
        <span aria-hidden>to</span>
        <label><span className="sr-only">Maximum price</span><input type="number" min="0" inputMode="numeric" value={filters.priceMax} onChange={(e) => onFilters({ ...filters, priceMax: e.target.value })} placeholder="Max" /></label>
      </fieldset>
      <label className={s.check}><input type="checkbox" checked={filters.inStock} onChange={(e) => onFilters({ ...filters, inStock: e.target.checked })} />Hide sold-out items</label>
      {filtered ? <button type="button" className={s.textButton} onClick={() => onFilters({ ...EMPTY_FILTERS, sort: filters.sort })}>Clear filters</button> : null}
    </div>
  );
  const banner = store.slides[0];
  const categoryTiles = store.categories.length >= 2;
  const activeCategory = store.categories.find((c) => c.id === categoryId);
  /** A grid's categories, or none when it doesn't show. */
  const gridCategories = ({ settings: { categoryIds, style } }: LayoutSection<"category_grid">) => {
    const picked = categoryIds.length ? categoryIds.map((id) => store.categories.find((c) => c.id === id)).filter((c): c is StoreCategory => Boolean(c)) : categoryTiles ? store.categories : [];
    return picked.slice(0, style === "rows" ? 4 : style === "mosaic" ? 5 : 12);
  };
  const categoryPhoto = (c: StoreCategory) => c.imageUrl || c.photoUrl;
  const rowProducts = (section: LayoutSection, c: StoreCategory) => store.sectionProducts?.[`${section.id}:${c.id}`] ?? [];
  const layout = store.layout ?? null;
  const homeSections = layout?.sections ?? DEFAULT_SECTIONS;
  const sections = page?.sections ?? homeSections;
  const heroIsHeading = !page || pageHeadingFromHero(page);
  /** With tabs, a search shows its results in the Shop tab instead of leaving nothing else on the page. */
  const parts = tabs ? profileParts(sections) : null;
  /** Whether a section is on the page now. A search or a category leaves only the products of the home page. */
  const isShown = (section: LayoutSection) => section.visible && (Boolean(page) || Boolean(parts) || home || section.type === "catalog");
  /** A home page without its hero still says whose it is. Stores without a design of their own stay as they were. */
  const needsHeading = !page && layout && !sections.some((section) => section.type === "hero" && isShown(section));
  const sectionProducts = (ids: string[]) => {
    const known = new Map([...(store.sectionProducts ? Object.values(store.sectionProducts).flat() : []), ...store.products.items, ...featured, ...best].map((p) => [p.id, p]));
    return collapseGroups(ids.map((id) => known.get(id)).filter((p): p is StoreProduct => Boolean(p)));
  };
  const homeHref = (rest = "") => storeHref(`/store/${store.workspace}${rest}`);
  /** Links in the header and on the home page: "/x" is relative to the store home, "#x" an anchor there, anything else absolute. "" for a page that is not live. */
  const linkFor = (href: string) => {
    if (href.startsWith("/pages/") && !store.pageSlugs?.includes(pageSlugFromHref(href) ?? "")) return "";
    if (href.startsWith("/")) return homeHref(href === "/" ? "" : href);
    return page && href.startsWith("#") ? homeHref(href) : href;
  };
  /** Links in a section, which can also point at another section of the same page. */
  const sectionLinkFor = (href: string) => (page?.sections.some((section) => section.visible && href === `#section-${section.id}`) ? href : linkFor(href));
  // Actions that scroll or filter on the home page open the store home, or the category, from a page.
  const toCatalog: ActionTarget = page ? { href: homeHref("#all-products") } : { onClick: openShop };
  const toCategory = (category: StoreCategory): ActionTarget => (page ? { href: homeHref(`/category/${category.slug}`) } : { onClick: () => pickCategory(category.id) });
  const { auto: autoProducts, linked: linkedProducts, spotlight, featuredItems, isEmpty } = sectionContent(store, sections, featured);
  const photoLinks: PhotoLinks = {
    seller: (href) => (href && sectionLinkFor(href) ? { href: sectionLinkFor(href) } : undefined),
    category: toCategory,
    product: (product) => {
      const href = productHref(product);
      const open = () => onOpenProduct(product);
      return href ? { href, open } : { onClick: open };
    },
  };
  const productActions: ProductActions = { link: photoLinks.product, quantity: (product) => quantities.get(product.id) ?? 0, onAdd, onDecrease: (product) => onDecrease(product.id) };
  /** The first section with photos. They are on the first screen, so they load before the rest. */
  const firstPictured = sections.find((section) => {
    if (!isShown(section)) return false;
    switch (section.type) {
      case "hero": {
        const { settings } = section as LayoutSection<"hero">;
        return page || !isPhotoHero(settings.style) ? settings.style !== "profile" : heroPhotos(settings, autoProducts).length > 0;
      }
      case "category_grid": {
        const grid = section as LayoutSection<"category_grid">;
        return gridCategories(grid).some((c) => (grid.settings.style === "rows" ? rowProducts(grid, c).length : categoryPhoto(c)));
      }
      case "product_spotlight": return Boolean(spotlight(section as LayoutSection<"product_spotlight">)?.photos.length);
      case "photo_strip":
      case "tile_mosaic":
      case "shop_look":
      case "before_after":
      case "story_steps":
      case "featured_products": return !isEmpty(section);
      case "best_sellers": return best.length > 0;
      case "collection": return Boolean(store.sectionProducts?.[section.id]?.length);
      case "catalog": return !page;
      default: return false;
    }
  });
  const homeGrid = homeSections.find((section) => section.visible && section.type === "category_grid");
  const homeCategories: ActionTarget = { href: homeHref(homeGrid && categoryTiles ? `#section-${homeGrid.id}` : "#all-products") };
  const scrollToCategories: ActionTarget = { onClick: () => document.querySelector("[data-category-grid]")?.scrollIntoView({ behavior: "smooth" }) };
  const promiseList = <ul className={s.promises} aria-label="Why shop here" style={{ "--promise-cols": promises.length } as CSSProperties}>{promises.map((p) => <li key={p.title}><span className={s.promiseIcon}>{p.icon}</span><span><strong>{p.title}</strong><span>{p.body}</span></span></li>)}</ul>;
  const categoryHref = (category: StoreCategory) => homeHref(`/category/${category.slug}`);
  /** What is known of a category for its tab: the products loaded for it, or else those on the page. */
  const tabProducts = (category: StoreCategory) => {
    const own = parts?.row && store.sectionProducts?.[`${parts.row.id}:${category.id}`];
    if (own?.length) return [...own];
    return [...new Map([...store.products.items, ...featured, ...best].filter((product) => product.categoryIds?.includes(category.id)).map((product) => [product.id, product])).values()];
  };
  const catalogSection = (section: LayoutSection<"catalog">) => (
        <section className={`${s.section} ${s.catalogSection}`} id="all-products" aria-labelledby="catalog-head">
          <div className={s.sectionHead}>
            <h2 id="catalog-head">{query ? `Results for “${query}”` : activeCategory?.name ?? (section.settings.title || "All products")}</h2>
            <span role="status">{searching ? "Updating…" : `${store.products.total} ${store.products.total === 1 ? "product" : "products"}`}</span>
          </div>
          {activeCategory?.description && !query ? <p className={s.categoryLead}>{activeCategory.description}</p> : null}
          <div className={s.catalog}>
            <aside className={s.filters} aria-label="Filter products">{filterFields}</aside>
            <div className="min-w-0">
              <div className={s.toolbar}>
                <button type="button" className={s.filterButton} onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={15} />Filters{filtered ? <span className={s.dot} aria-label="active" /> : null}</button>
                <label className={s.sortLabel}><span>Sort by</span>
                  <select className={s.sort} value={filters.sort} onChange={(e) => onFilters({ ...filters, sort: e.target.value })}>
                    <option value="newest">Newest</option><option value="priceAsc">Price: low to high</option><option value="priceDesc">Price: high to low</option><option value="name">Name: A to Z</option>
                  </select>
                </label>
              </div>
              {store.products.items.length ? <div className={s.grid} aria-busy={searching}>{cards(store.products.items, section === firstPictured)}</div> : (
                <div className={s.empty}>
                  <p><strong>{query ? `Nothing matches “${query}”.` : "No products here yet."}</strong></p>
                  <p>{query || filtered || categoryId !== "all" ? "Try a different word or clear your filters." : "Check back soon for new arrivals."}</p>
                  {query || filtered || categoryId !== "all" ? <button type="button" className={s.ghost} onClick={resetAll}>Show all products</button> : null}
                </div>
              )}
              {store.products.total > store.products.items.length ? <div className={s.loadMore}>
                <p>Showing {store.products.items.length} of {store.products.total}</p>
                <button type="button" className={s.ghost} disabled={searching} onClick={onLoadMore}>{searching ? "Loading…" : "Show more products"}</button>
              </div> : null}
            </div>
          </div>
        </section>
  );
  const photoSection = (id: string, headId: string, title: string, label: string, items: StoreProduct[], first: boolean) => (
    <PhotoSection id={id} headId={headId} title={title} label={label} aside={<Action to={toCatalog} className={s.textButton}>View all</Action>} items={items.slice(0, PHOTO_ROWS * 3)} productHref={productHref} onOpen={profile!.onQuickView} first={first} />
  );
  function renderSection(section: LayoutSection): ReactNode {
    // An editor says what is missing. A shopper sees nothing, so there is nothing to load either.
    if (!editing && isEmpty(section)) return null;
    const first = section === firstPictured;
    switch (section.type) {
      case "hero": {
        const hero = section as LayoutSection<"hero">;
        const title = hero.settings.title || page?.title || store.storeName;
        const heading: HeroHeading = heroIsHeading ? "h1" : "h2";
        const sectionPicks = Object.entries(store.sectionProducts ?? {}).flatMap(([key, items]) => (key === AUTO_PRODUCTS ? [] : items));
        const showcase = page ? [...sectionPicks, ...best, ...store.products.items] : [...featured, ...best, ...store.products.items];
        const pictured = showcase.filter((p) => p.imageUrls[0]);
        // The home page shows a product's photo again when it is in two of these lists. A page shows it once.
        const photos = (page ? [...new Map(pictured.map((p) => [p.id, p])).values()] : pictured).map((p) => p.imageUrls[0]);
        // Covers belong to the home page. A page has its own image instead.
        const ownImage = page && !hero.settings.imageUrl.startsWith("#") && hero.settings.imageUrl !== failedImage ? hero.settings.imageUrl : "";
        const onImageFail = () => setFailedImage(ownImage);
        if (hero.settings.style === "profile" && !page) {
          const productTotal = profile ? profile.productTotal : store.products.total;
          const stats = [
            productTotal ? { value: productTotal, label: productTotal === 1 ? "product" : "products" } : null,
            store.categories.length ? { value: store.categories.length, label: store.categories.length === 1 ? "category" : "categories" } : null,
          ].filter((stat): stat is { value: number; label: string } => Boolean(stat));
          return <HeroProfile
            name={store.storeName}
            logoUrl={store.logoUrl ?? null}
            stats={stats}
            headline={hero.settings.title && hero.settings.title !== store.storeName ? hero.settings.title : ""}
            bio={hero.settings.subtitle || store.seoDescription || store.footer?.brand?.tagline || ""}
            ctaLabel={hero.settings.ctaLabel || "Shop now"}
            onCta={openShop}
            contactHref={store.whatsappPhone ? `https://wa.me/91${store.whatsappPhone}?text=${encodeURIComponent(layout?.whatsappButton.message || `Hi ${store.storeName}`)}` : null}
            onContact={tabs?.includes("contact") ? () => profile!.onTab("contact") : store.footer ? scrollToFooter : undefined}
            arriving={profile?.arriving}
            instead={<h1 className="sr-only">{store.storeName}</h1>}
          />;
        }
        const intro = <StoreIntro store={store} heading={heading} pictures={photos.slice(0, 3)} ownImage={ownImage} onImageFail={onImageFail} copy={{ ...hero.settings, title }} shop={toCatalog} browseCategories={categoryTiles ? (page ? homeCategories : scrollToCategories) : undefined} />;
        if (isPhotoHero(hero.settings.style) && !page) {
          const Hero = hero.settings.style === "moving" ? HeroMoving : HeroDuo;
          return <Hero id={section.id} title={title} subtitle={hero.settings.subtitle || store.seoDescription || store.footer?.brand?.tagline || ""} ctaLabel={hero.settings.ctaLabel || "Shop all"} photos={heroPhotos(hero.settings, autoProducts)} cta={toCatalog} heading={heading} instead={intro} />;
        }
        if (hero.settings.style === "split" || hero.settings.style === "statement") {
          const props = {
            title,
            heading,
            subtitle: hero.settings.subtitle || store.seoDescription || `Order directly from ${store.storeName}.`,
            ctaLabel: hero.settings.ctaLabel || "Shop all",
            imageUrl: (page ? ownImage || null : banner?.imageUrl) ?? photos[0] ?? null,
            onImageFail: ownImage ? onImageFail : undefined,
            cta: toCatalog,
          };
          return hero.settings.style === "split" ? <HeroSplit {...props} /> : <HeroStatement {...props} />;
        }
        if (hero.settings.style === "covers" && banner?.imageUrl && !page) return <>
          <h1 className="sr-only">{store.storeName}</h1>
          <section className={s.banner} aria-label="Store offer"><CoverHero slide={banner} preload onVisible={() => onCoverEvent?.("COVER_IMPRESSION", banner.id)} onCtaClick={() => onCoverEvent?.("COVER_CLICK", banner.id)} /></section>
        </>;
        return intro;
      }
      case "trust_badges":
        return <TrustBadgesSection items={(section as LayoutSection<"trust_badges">).settings.items} fallback={promiseList} />;
      case "category_grid": {
        const grid = section as LayoutSection<"category_grid">;
        const { style, title, eyebrow } = grid.settings;
        const picked = gridCategories(grid);
        if (!picked.length) return null;
        const head = (style === "tiles" || style === "round") && !eyebrow ? <SectionHead id={`cat-head-${section.id}`} title={title} /> : (
          <div className={s.sectionHead}>
            <div>{eyebrow ? <p className={s.eyebrow}>{eyebrow}</p> : null}{title ? <h2 id={`cat-head-${section.id}`}>{title}</h2> : null}</div>
            {style !== "tiles" && style !== "round" ? <ViewAllPill label="All products" to={toCatalog} /> : null}
          </div>
        );
        if (style === "rows") {
          const firstRow = first ? picked.find((c) => rowProducts(section, c).length) : undefined;
          return <section className={s.section} id={`section-${section.id}`} data-category-grid="" aria-labelledby={title ? `cat-head-${section.id}` : undefined} aria-label={title ? undefined : "Shop by category"}>
            {head}
            {picked.map((c) => {
              const items = rowProducts(section, c);
              if (!items.length) return null;
              const src = categoryPhoto(c);
              return <div key={c.id} className={s.categoryRow}>
                <div className={s.categoryRowHead}><h3>{c.name}</h3><Action to={toCategory(c)} className={s.textButton}>View all</Action></div>
                <div className={s.categoryRowBody}>
                  <Action to={toCategory(c)} className={src ? s.categoryBanner : `${s.categoryBanner} ${s.textTile}`} aria-label={`Shop ${c.name}`} data-text-tile={src ? undefined : ""}>
                    {src ? <span className={s.categoryBannerArt}><StoreImage src={src} alt="" sizes="(max-width: 599px) 45vw, 280px" preload={c === firstRow} /></span> : null}
                    <span className={s.categoryBannerLabel}><strong>{c.name}</strong><span>Shop now →</span></span>
                  </Action>
                  {cards(items.slice(0, 7), c === firstRow)}
                </div>
              </div>;
            })}
          </section>;
        }
        const plain = <section className={s.section} id={`section-${section.id}`} data-category-grid="" aria-labelledby={title ? `cat-head-${section.id}` : undefined} aria-label={title ? undefined : "Shop by category"}>
          {head}
          <div className={style === "mosaic" ? s.categoryMosaic : style === "photo" ? s.categoryPhotos : style === "round" ? s.categoryRound : s.categoryGrid}>{picked.map((c, index) => {
            const src = categoryPhoto(c);
            const art = style === "tiles" ? s.categoryArt : s.categoryCardArt;
            return <Action key={c.id} to={toCategory(c)} className={style === "tiles" ? s.categoryTile : s.categoryCard}>
              {src
                ? <span className={art}><StoreImage src={src} alt="" sizes={style === "mosaic" && !index ? FIRST_MOSAIC_SIZES : CATEGORY_SIZES[style]} preload={first && index < FIRST_PHOTOS} /></span>
                // A name doesn't fit in the small circle, so there it stays underneath.
                : <span className={`${art} ${s.textTile}`} data-text-tile="">{style === "round" ? <ShoppingBag aria-hidden /> : <span>{c.name}</span>}</span>}
              {src || style === "round" ? <span className={style === "tiles" ? s.categoryName : s.categoryCardName}>{c.name}</span> : null}
              {style === "mosaic" ? <span className={s.categoryCardArrow} aria-hidden>↗</span> : null}
            </Action>;
          })}</div>
        </section>;
        return profile && style === "round"
          ? <StorySection id={section.id} title={title} head={head} categories={picked} photoOf={categoryPhoto} hrefOf={categoryHref} page={profile} sizes={CATEGORY_SIZES.round} preload={first ? FIRST_PHOTOS : 0} instead={plain} />
          : plain;
      }
      case "featured_products": {
        const list = section as LayoutSection<"featured_products">;
        const { title, display } = list.settings;
        const items = featuredItems(list);
        if (!items.length) return null;
        if (profile && display === "grid") return photoSection(`section-${section.id}`, "featured-head", title, "Featured picks", items, first);
        return display === "grid"
          ? <section id={`section-${section.id}`} className={`${s.section} ${s.productGridSection}`} aria-labelledby="featured-head"><SectionHead id="featured-head" title={title} aside={<Action to={toCatalog} className={s.textButton}>View all</Action>} />{productGrid(title || "Featured picks", page ? items : items.slice(0, 6), first)}</section>
          : <section id={display === "tall" ? `section-${section.id}` : undefined} className={s.section} aria-labelledby="featured-head"><SectionHead id="featured-head" title={title} />{row(title || "Featured picks", items, first, display === "tall" ? TallCards : ProductRow)}</section>;
      }
      case "collection": {
        const collection = section as LayoutSection<"collection">;
        const items = store.sectionProducts?.[section.id] ?? [];
        if (!items.length) return null;
        const category = store.categories.find((c) => c.id === collection.settings.categoryId);
        const label = collection.settings.title || category?.name || "Collection";
        return <section id={`section-${section.id}`} className={s.section} aria-labelledby={`col-${section.id}`}>
          <SectionHead id={`col-${section.id}`} title={label} aside={category ? <Action to={toCategory(category)} className={s.textButton}>View all</Action> : undefined} />
          {row(label, items, first)}
        </section>;
      }
      case "promo_banner":
        return <PromoBannerSection section={section as LayoutSection<"promo_banner">} storeHref={sectionLinkFor} />;
      case "video_shopping":
        return <VideoShoppingSection section={section as LayoutSection<"video_shopping">} renderProducts={(ids) => cards(sectionProducts(ids))} renderChip={(id) => {
          const product = sectionProducts([id])[0];
          if (!product) return null;
          const qty = quantities.get(product.id) ?? 0;
          return <div className={s.reelChip}>
            <button type="button" className={s.reelChipInfo} onClick={() => onOpenProduct(product)}>
              <span className={s.reelChipImage}>{product.imageUrls[0] ? <StoreImage src={product.imageUrls[0]} alt="" sizes="40px" /> : null}</span>
              <span className="min-w-0"><span className={s.reelChipName}>{cardName(product)}</span><span className={s.reelChipPrice}>{priceLabel(product)}</span></span>
            </button>
            <button type="button" className={s.reelChipAdd} disabled={!cardInStock(product)} aria-label={product.group ? `Choose options for ${cardName(product)}` : qty ? `${product.name}: ${qty} in cart, add one more` : `Add ${product.name} to cart`} onClick={() => onAdd(product)}>{product.group ? <ChevronRight size={16} /> : qty ? qty : <Plus size={16} />}</button>
          </div>;
        }} />;
      case "bundles": {
        const title = (section as LayoutSection<"bundles">).settings.title;
        return store.bundles?.length ? <section className={s.section} aria-labelledby="bundle-head"><SectionHead id="bundle-head" title={title} aside="Save when you buy these as a set" /><Rail label="Bundle offers" wide>{store.bundles.map((bundle) => (
          <article key={bundle.id} className={s.bundle}>
            <div className={s.bundleImages}>{bundle.components.slice(0, 3).map((item, i) => <span key={item.product.id}>{i > 0 ? <Plus className={s.bundlePlus} size={12} aria-hidden /> : null}<span className={s.bundleImage}><StoreImage src={item.product.imageUrls[0]} alt={item.product.name} sizes="64px" /></span></span>)}</div>
            <h3>{bundle.name}</h3>
            <p className={s.bundleItems}>{bundle.components.map((c) => `${c.quantity} × ${c.product.name}`).join(", ")}</p>
            <div className={s.price}>{formatStorePrice(bundle.total)}<del>{formatStorePrice(bundle.subtotal)}</del></div>
            <p className={s.saving}>You save {formatStorePrice(bundle.savings)}</p>
            <button type="button" className={`${s.add} w-full`} disabled={bundle.components.some((c) => !c.product.inStock)} onClick={() => onBundle(bundle)}><Plus size={15} />Add set to cart</button>
          </article>
        ))}</Rail></section> : null;
      }
      case "upsell": {
        const title = (section as LayoutSection<"upsell">).settings.title;
        const shown = new Set([...featuredIds, ...best.flatMap(cardIds)]);
        const related = (store.products.related ?? []).filter((p) => !shown.has(p.id)).slice(0, 10);
        return related.length ? <section className={s.section} aria-labelledby="upsell-head"><SectionHead id="upsell-head" title={title} />{row(title || "You may also like", related, first)}</section> : null;
      }
      case "best_sellers": {
        const { title, display } = (section as LayoutSection<"best_sellers">).settings;
        if (!best.length) return null;
        if (profile && display === "grid") return photoSection("best-sellers", "best-head", title, "Best sellers", best, first);
        return display === "grid"
          ? <section className={`${s.section} ${s.productGridSection}`} id="best-sellers" aria-labelledby="best-head"><SectionHead id="best-head" title={title} aside={<Action to={toCatalog} className={s.textButton}>View all</Action>} />{productGrid(title || "Best sellers", best.slice(0, 6), first)}</section>
          : <section className={s.section} id="best-sellers" aria-labelledby="best-head"><SectionHead id="best-head" title={title} />{row(title || "Best sellers", best, first)}</section>;
      }
      case "testimonials":
        return <TestimonialsSection section={section as LayoutSection<"testimonials">} />;
      case "rich_text":
        return <RichTextSection section={section as LayoutSection<"rich_text">} />;
      case "profile_tabs":
        return page ? null : tabs ? <ProfileTabRow tabs={tabs} tab={profile!.tab} onTab={(tab) => profile!.onTab(tab)} instead={<ProfileTabs onHome={() => profile!.onTab("home")} onShop={() => profile!.onTab("shop")} onCategories={tabs.includes("categories") ? () => profile!.onTab("categories") : undefined} onContact={() => profile!.onTab(tabs.includes("contact") ? "contact" : "home")} />} /> : <ProfileTabs
          onHome={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          onShop={scrollToCatalog}
          onCategories={categoryTiles ? () => document.querySelector("[data-category-grid]")?.scrollIntoView({ behavior: "smooth" }) : undefined}
          onContact={scrollToFooter}
        />;
      case "countdown": {
        const timer = <CountdownSection section={section as LayoutSection<"countdown">} storeHref={sectionLinkFor} />;
        return (section as LayoutSection<"countdown">).settings.style === "festive"
          ? <FestiveCountdown section={section as LayoutSection<"countdown">} accent={layout?.tokens.accent ?? store.accentColor} linkFor={sectionLinkFor} instead={timer} />
          : timer;
      }
      case "contact_details":
        return <ContactDetailsSection section={section as LayoutSection<"contact_details">} facts={store.facts ?? null} />;
      case "faq":
        return <FaqSection section={section as LayoutSection<"faq">} facts={store.facts ?? null} linkFor={linkFor} pageTitle={heroIsHeading ? undefined : page?.title} />;
      case "image_text":
        return <ImageTextSection section={section as LayoutSection<"image_text">} linkFor={sectionLinkFor} />;
      case "photo_strip": {
        const strip = section as LayoutSection<"photo_strip">;
        return <PhotoStrip id={section.id} title={strip.settings.title} photos={stripPhotos(strip, autoProducts, photoLinks)} first={first} />;
      }
      case "scrolling_words":
        return <ScrollingWords id={section.id} words={shownWords(section as LayoutSection<"scrolling_words">, store.categories)} />;
      case "product_spotlight":
        return <ProductSpotlight id={section.id} spotlight={spotlight(section as LayoutSection<"product_spotlight">)} actions={productActions} first={first} />;
      case "shop_look": {
        const look = section as LayoutSection<"shop_look">;
        const { title, imageUrl, imageAlt } = look.settings;
        return <ShopLook id={section.id} title={title} photo={{ url: imageUrl, alt: imageAlt }} points={lookPoints(look, linkedProducts(section))} actions={productActions} first={first} />;
      }
      case "before_after": {
        const compare = section as LayoutSection<"before_after">;
        return <BeforeAfter id={section.id} title={compare.settings.title} sides={comparedPhotos(compare)} first={first} />;
      }
      case "story_steps": {
        const story = section as LayoutSection<"story_steps">;
        return <StorySteps id={section.id} title={story.settings.title} steps={storySteps(story)} first={first} />;
      }
      case "tile_mosaic": {
        const mosaic = section as LayoutSection<"tile_mosaic">;
        return <TileMosaic id={section.id} title={mosaic.settings.title} tiles={mosaicTiles(mosaic, store.categories, autoProducts, photoLinks)} first={first} />;
      }
      default:
        return null;
    }
  }

  const header = layout?.header;
  const menuHref = (link: MenuLink) => {
    if (link.kind === "policy") return homeHref(`/${link.value}`);
    if (link.kind === "section") return linkFor(`#section-${link.value}`);
    if (link.kind === "category") {
      const category = page && store.categories.find((c) => c.id === link.value);
      return linkFor(category ? `/category/${category.slug}` : "#all-products");
    }
    return linkFor(link.value);
  };
  const menu = (header?.menu ?? []).filter(menuHref);
  const menuLinks = menu.map((link, index) => (
    <a key={`${link.kind}-${link.value}-${index}`} href={menuHref(link)} {...(link.kind === "url" && /^https?:\/\//i.test(link.value) ? { target: "_blank", rel: "noopener noreferrer" } : {})} onClick={page ? undefined : (event) => {
      if (link.kind === "category") { event.preventDefault(); if (detail && !tabs) onHome?.(); pickCategory(link.value); }
      else if (link.kind === "section" && detail && !tabs) { onHome?.(); }
    }}>{link.label}</a>
  ));
  const search = <>
    <Search aria-hidden />
    <input aria-label="Search products" type="search" name={page ? "q" : undefined} value={query} onChange={(e) => onQueryChange(e.target.value)} placeholder={`Search ${store.storeName}`} enterKeyHint="search" />
    {query ? <button type="button" aria-label="Clear search" onClick={() => onQueryChange("")}><X size={16} /></button> : null}
  </>;
  const goHome = () => { if (tabs) { profile!.onHome(); return; } if (detail) onHome?.(); onFilters(EMPTY_FILTERS); onQueryChange(""); onCategoryChange("all"); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const pickChip = (id: string) => { if (tabs) profile!.onTab("shop", "all-products"); onCategoryChange(id); };
  const drawSection = (section: LayoutSection) => {
    const content = !page && section.type === "catalog" ? catalogSection(section as LayoutSection<"catalog">) : renderSection(section);
    return <PreviewMark key={section.id} section={section}>{content}</PreviewMark>;
  };
  const panel = (tab: ProfileTab, content: ReactNode) => (tabs?.includes(tab) ? <ProfilePanel tab={tab} current={profile!.tab} instead={tab === profile!.tab ? content : null}>{content}</ProfilePanel> : null);
  const areaLabel = (label: string) => (page ? undefined : label);
  return <>
    <PreviewMark area="header" label={areaLabel("Header")}>
    {header?.announcement.enabled ? <AnnouncementBar text={header.announcement.text} href={header.announcement.href} storeHref={linkFor} marquee={header.announcement.style === "marquee"} /> : null}
    <header className={s.header}><div className={`${s.inner} ${s.topbar}`}>
      <a className={s.brand} href={storeHref(`/store/${store.workspace}`)} onClick={(event) => { if (!detail || page) return; event.preventDefault(); onHome?.(); }}>
        <span className={s.logo}>{store.logoUrl ? <StoreImage src={store.logoUrl} alt="" sizes="36px" /> : <span className={s.monogram}>{store.storeName.trim().charAt(0).toUpperCase()}</span>}</span>
        <span>{store.storeName}</span>
      </a>
      {menu.length ? <nav className={s.inlineMenu} aria-label="Store menu">{menuLinks}</nav> : null}
      {/* The results are on the store home, so a page sends the search there. */}
      {page ? <form className={s.search} role="search" action={homeHref()} onSubmit={onSearch}>{search}</form> : <div className={s.search} role="search">{search}</div>}
      <button type="button" className={s.icon} aria-label={`Open cart, ${cartCount} items`} onClick={onOpenCart}><ShoppingBag size={21} />{cartCount ? <span className={s.badge}>{cartCount}</span> : null}</button>
    </div>
    {menu.length ? <nav className={`${s.inner} ${s.menu}`} aria-label="Store menu">{menuLinks}</nav> : null}
    </header>
    </PreviewMark>
    <div className={s.inner} data-page={(page && !detail) || undefined}>
      {detail ?? <>
      {header?.showCategoryBar === false ? null : <PreviewMark area="header" label={areaLabel("Header")}><nav className={s.categories} aria-label="Product categories">
        {page ? <a href={homeHref("#all-products")}><Grid2X2 size={16} />All products</a> : <button type="button" aria-pressed={categoryId === "all"} onClick={() => pickChip("all")}><Grid2X2 size={16} />All products</button>}
        {store.categories.map((c) => {
          const content = <>{c.imageUrl ? <span className={s.categoryImage}><StoreImage src={c.imageUrl} alt="" sizes="26px" /></span> : null}{c.name}</>;
          return page ? <a key={c.id} href={homeHref(`/category/${c.slug}`)}>{content}</a> : <button type="button" key={c.id} aria-pressed={categoryId === c.id} onClick={() => pickChip(c.id)}>{content}</button>;
        })}
      </nav></PreviewMark>}
      {heroIsHeading ? null : <h1 className={s.pageTitle}>{page?.title}</h1>}
      {needsHeading ? <h1 className="sr-only">{store.storeName}</h1> : null}
      {parts ? <>
        {[...parts.above, parts.row].map(drawSection)}
        {panel("home", parts.home.map(drawSection))}
        {panel("shop", parts.catalog && drawSection(parts.catalog))}
        {panel("categories", <CategoriesTab categories={store.categories} productsOf={tabProducts} hrefOf={categoryHref} productHref={productHref} page={profile!} />)}
        {panel("contact", <ContactTab store={store} />)}
      </> : sections.map((section) => (isShown(section) ? drawSection(section) : null))}
      </>}
    </div>
    <PreviewMark area="footer" label={areaLabel("Footer")}><StorefrontFooter footer={store.footer} /></PreviewMark>
    {layout?.tokens.mobileNav ? <MobileTabBar cartCount={cartCount} home={page ? { href: homeHref() } : { onClick: goHome }} shop={page || tabs ? toCatalog : { onClick: () => { if (detail) onHome?.(); requestAnimationFrame(scrollToCatalog); } }}
      categories={!store.categories.length ? undefined : page ? homeCategories : tabs?.includes("categories") ? { onClick: () => profile!.onTab("categories") } : { onClick: () => { if (detail) onHome?.(); requestAnimationFrame(() => (document.querySelector("[data-category-grid]") ?? document.getElementById("all-products"))?.scrollIntoView({ behavior: "smooth" })); } }}
      onCart={onOpenCart} /> : null}
    {layout?.whatsappButton.enabled && store.whatsappPhone ? <WhatsAppFloat phone={store.whatsappPhone} message={layout.whatsappButton.message} position={layout.whatsappButton.position} storeName={store.storeName} /> : null}
    <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}><DialogContent className="max-w-sm rounded-lg"><DialogTitle>Filter products</DialogTitle>{filterFields}<button type="button" className="h-11 rounded-md bg-zinc-900 text-sm font-semibold text-white" onClick={() => setFiltersOpen(false)}>Show {store.products.total} products</button></DialogContent></Dialog>
  </>;
}
