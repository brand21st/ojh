"use client";

import { useEffect, useRef, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { House, LayoutGrid, Mail, MessageCircle, ShoppingBag, Store } from "lucide-react";
import { makeSection } from "@/modules/storefront/layout/schema";
import { cardInStock, cardName, priceLabel } from "@/modules/storefront/variants";
import { openHere } from "./marketplace-tile";
import { ContactDetailsSection } from "./page-sections";
import { profileContact, TAB_ROW_TOP, type ProfilePage, type ProfileTab } from "./profile";
import { useStoreHref } from "./store-base";
import { PlainImage, StoreImage } from "./store-image";
import { SectionHead } from "./store-sections";
import type { StoreCategory, StorePayload, StoreProduct } from "./store-types";
import market from "./marketplace.module.css";
import s from "./profile.module.css";

/** The parts of the Profile layout that work like a social profile. */

/** Social-profile header: round logo, name, counts, a short bio and two buttons. */
export function HeroProfile({ name, logoUrl, stats, headline, bio, ctaLabel, onCta, contactHref, onContact, arriving }: {
  name: string; logoUrl: string | null; stats: Array<{ value: number; label: string }>; headline: string; bio: string;
  ctaLabel: string; onCta: () => void; contactHref: string | null;
  /** Left out when the store has no contact details to go to. */
  onContact?: () => void;
  /** The first time it is shown, so it may arrive. */
  arriving?: boolean;
}) {
  return (
    <section className={`${market.profile} ${s.hero} ${s.column}`} data-arriving={arriving || undefined} aria-labelledby="hero-title">
      <span className={market.profileAvatar}>
        {logoUrl ? (
          <PlainImage src={logoUrl} />
        ) : <span aria-hidden>{name.trim().charAt(0).toUpperCase()}</span>}
      </span>
      <div className={market.profileHead}>
        <h1 id="hero-title">{name}</h1>
        {stats.length ? <dl className={market.profileStats}>{stats.map((stat) => <div key={stat.label}><dt>{stat.label}</dt><dd>{stat.value.toLocaleString("en-IN")}</dd></div>)}</dl> : null}
      </div>
      <div className={market.profileBio}>
        {headline ? <p className={market.profileHeadline}>{headline}</p> : null}
        {bio ? <p>{bio}</p> : null}
        <div className={market.profileActions}>
          <button type="button" className={market.primary} onClick={onCta}>{ctaLabel}</button>
          {contactHref ? (
            <a className={market.profileIcon} href={contactHref} target="_blank" rel="noopener noreferrer" aria-label={`Message ${name} on WhatsApp`}><MessageCircle size={17} aria-hidden /></a>
          ) : onContact && (
            <button type="button" className={market.profileIcon} onClick={onContact} aria-label={`Contact ${name}`}><Mail size={17} aria-hidden /></button>
          )}
        </div>
      </div>
    </section>
  );
}

const TAB_LABELS: Record<ProfileTab, { label: string; icon: ReactNode }> = {
  home: { label: "Home", icon: <House size={17} aria-hidden /> },
  shop: { label: "Shop", icon: <Store size={17} aria-hidden /> },
  categories: { label: "Categories", icon: <LayoutGrid size={17} aria-hidden /> },
  contact: { label: "Contact", icon: <Mail size={17} aria-hidden /> },
};
const tabId = (tab: ProfileTab) => `store-tab-${tab}`;
const panelId = (tab: ProfileTab) => `store-panel-${tab}`;

const never = () => () => {};
/** False in the server's HTML and until React has taken over. */
const useReady = () => useSyncExternalStore(never, () => true, () => false);

export function ProfileTabRow({ tabs, tab, onTab }: { tabs: ProfileTab[]; tab: ProfileTab; onTab: (tab: ProfileTab) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const at = Math.max(0, tabs.indexOf(tab));
  // The row sticks under the header, whose height depends on the store's logo, menu and search.
  useEffect(() => {
    const store = row.current?.closest<HTMLElement>(`.${market.store}`);
    const header = store?.querySelector<HTMLElement>(`.${market.header}`);
    if (!store || !header) return;
    function measure() {
      store!.style.setProperty("--header-height", `${header!.offsetHeight}px`);
      store!.style.setProperty("--row-height", `${row.current?.offsetHeight ?? 0}px`);
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    row.current?.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus({ preventScroll: true });
    onTab(tabs[next]);
  }

  return <>
    <div id={TAB_ROW_TOP} className={s.rowTop} aria-hidden />
    <div ref={row} className={s.row}>
      <div role="tablist" aria-label="Store sections" className={s.tabs} style={{ "--tab-count": tabs.length, "--tab-at": at } as CSSProperties} onKeyDown={onKeyDown}>
        {tabs.map((one) => (
          <button key={one} type="button" role="tab" id={tabId(one)} aria-selected={one === tab} aria-controls={panelId(one)} tabIndex={one === tab ? 0 : -1} onClick={() => onTab(one)}>
            {TAB_LABELS[one].icon}<span>{TAB_LABELS[one].label}</span>
          </button>
        ))}
        <span className={s.line} aria-hidden />
      </div>
    </div>
  </>;
}

/** What a tab shows. The server sends every one, and without JavaScript they all stay on the page, one after another. */
export function ProfilePanel({ tab, current, children }: { tab: ProfileTab; current: ProfileTab; children: ReactNode }) {
  const ready = useReady();
  const away = tab !== current;
  return <div role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)} className={s.panel} data-away={away || undefined} hidden={ready && away}>{children}</div>;
}

const TILE_SIZES = "(max-width: 935px) 33vw, 312px";

/** Three square photos across at every width, each with its price. */
function PhotoGrid({ items, productHref, onOpen, first = false }: { items: StoreProduct[]; productHref: (product: StoreProduct) => string | undefined; onOpen: ProfilePage["onQuickView"]; first?: boolean }) {
  return (
    <ul className={s.photos} data-photo-grid="">
      {items.map((product, index) => {
        const name = cardName(product);
        const soldOut = !cardInStock(product);
        return (
          <li key={product.id}>
            <a className={s.photo} href={productHref(product) ?? "#"} data-opens-here="" data-soldout={soldOut || undefined} onClick={(event) => { const from = event.currentTarget; openHere(() => onOpen(items, index, from))(event); }}>
              {product.imageUrls[0]
                ? <StoreImage src={product.imageUrls[0]} alt={name} sizes={TILE_SIZES} preload={first && index < 3} />
                : <span className={s.blank}>{name}</span>}
              <span className={s.price}>{priceLabel(product)}</span>
              {soldOut ? <span className={s.soldOut}>Sold out</span> : null}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** A list of products as photos. */
export function PhotoSection({ id, headId, title, label, aside, ...grid }: { id: string; headId: string; title: string; /** Names the section when it has no title. */ label: string; aside: ReactNode } & Parameters<typeof PhotoGrid>[0]) {
  return (
    <section id={id} className={`${market.section} ${s.column}`} aria-labelledby={title ? headId : undefined} aria-label={title ? undefined : label}>
      <SectionHead id={headId} title={title} aside={aside} />
      <PhotoGrid {...grid} />
    </section>
  );
}

/** Round categories that open their products as a story. */
export function StorySection({ id, title, head, categories, photoOf, hrefOf, page, sizes, preload }: { id: string; title: string; /** Shows the title. */ head: ReactNode; categories: StoreCategory[]; photoOf: (category: StoreCategory) => string | null | undefined; hrefOf: (category: StoreCategory) => string; page: ProfilePage; sizes: string; preload: number }) {
  return (
    <section className={`${market.section} ${s.column}`} id={`section-${id}`} data-category-grid="" aria-labelledby={title ? `cat-head-${id}` : undefined} aria-label={title ? undefined : "Shop by category"}>
      {head}
      <div className={`${market.categoryRound} ${s.stories}`} data-arriving={page.arriving || undefined}>
        {categories.map((category, index) => {
          const src = photoOf(category);
          const viewed = page.viewed.has(category.id);
          const loading = page.loading === category.id;
          return (
            <a key={category.id} href={hrefOf(category)} className={`${market.categoryCard} ${s.story}`} style={{ "--at": Math.min(index, 5) } as CSSProperties} data-opens-here="" data-viewed={viewed || undefined} data-loading={loading || undefined} aria-busy={loading || undefined}
              onClick={(event) => { const from = event.currentTarget; openHere(() => page.onStory(category, from))(event); }}>
              <span className={`${market.categoryCardArt} ${s.ring}${src ? "" : ` ${market.textTile}`}`} data-text-tile={src ? undefined : ""}>
                {src ? <StoreImage src={src} alt="" sizes={sizes} preload={index < preload} /> : <ShoppingBag aria-hidden />}
              </span>
              <span className={market.categoryCardName}>{category.name}{viewed ? <span className="sr-only"> (viewed)</span> : null}</span>
            </a>
          );
        })}
      </div>
    </section>
  );
}

const CATEGORY_PHOTOS = 6;

export function CategoriesTab({ categories, productsOf, hrefOf, productHref, page }: { categories: StoreCategory[]; productsOf: (category: StoreCategory) => StoreProduct[]; hrefOf: (category: StoreCategory) => string; productHref: (product: StoreProduct) => string | undefined; page: ProfilePage }) {
  return categories.map((category) => {
    const items = productsOf(category).sort((a, b) => Number(cardInStock(b)) - Number(cardInStock(a))).slice(0, CATEGORY_PHOTOS);
    return (
      <section key={category.id} className={`${market.section} ${s.column}`} aria-labelledby={`tab-category-${category.id}`}>
        <div className={market.sectionHead}>
          <h2 id={`tab-category-${category.id}`}>{category.name}</h2>
          <span><a className={market.textButton} href={hrefOf(category)} data-opens-here="" onClick={openHere(() => page.onCategory(category.id))}>View all<span className="sr-only"> {category.name}</span></a></span>
        </div>
        {items.length ? <PhotoGrid items={items} productHref={productHref} onOpen={page.onQuickView} /> : null}
      </section>
    );
  });
}

const CONTACT = makeSection("contact_details", "store-contact", { title: "Get in touch" });

/** Only what the store already shows elsewhere. */
export function ContactTab({ store }: { store: StorePayload }) {
  const storeHref = useStoreHref();
  const contact = profileContact(store);
  if (!contact) return null;
  return <>
    <ContactDetailsSection section={CONTACT} facts={contact.facts} />
    {contact.policies.length ? (
      <section className={`${market.section} ${market.reading}`} aria-labelledby="store-policies">
        <h2 id="store-policies">Shipping and policies</h2>
        <ul className={s.policies}>
          {contact.policies.map((policy) => policy.href ? <li key={policy.href}><a href={storeHref(policy.href)}>{policy.label}</a></li> : null)}
        </ul>
      </section>
    ) : null}
  </>;
}
