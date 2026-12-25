import type { StorePayload } from "@/components/storefront/store-types";
import { withAutoProducts } from "@/modules/storefront/layout/premium";
import { makeSection, type LayoutSection } from "@/modules/storefront/layout/schema";

/** The mockup's photos, in all shapes. */
const PHOTO = {
  mint: "1583391733956-3750e0ff4e8b", blue: "1610030469983-98e550d6193c", rani: "1617627143750-d86bc21e42bb", white: "1558769132-cb1aea458c5e", rack: "1490481651871-ab68de25d43d", shop: "1445205170230-053b83016050",
  chain: "1599643478518-a784e5dc4c8f", ring: "1605100804763-247f67b3557e", band: "1611591437281-460bfbe1220a", pearls: "1515562141207-7a88fb7ce338", earrings: "1535632066927-ab7c9ab60908",
  chair: "1586023492125-27b2c045efd7", sofa: "1555041469-a586c61ea9bc", lamp: "1524758631624-e2822e304c36", frames: "1513519245088-0e12902e5a38", room: "1616046229478-9901c5536a45",
};
type Name = keyof typeof PHOTO;
const url = (name: Name) => `/dev/fixture-photo/${PHOTO[name]}`;
const photo = (name: Name, href = "") => ({ url: url(name), alt: "", href });
const tile = (name: Name, label: string, href = "/category/home") => ({ imageUrl: url(name), imageAlt: "", label, href });

const SAMPLES: Record<string, () => LayoutSection[]> = {
  cinema: () => [
    makeSection("hero", "hero", { style: "moving", title: "Woven to be worn", subtitle: "Handloom silks for weddings, festivals and every day in between.", ctaLabel: "Shop sarees", photos: [photo("rani"), photo("blue"), photo("mint")] }),
    makeSection("scrolling_words", "words", { words: ["Silk", "Zari", "Cotton", "Handloom"] }),
    makeSection("tile_mosaic", "tiles", { title: "Shop by occasion", tiles: [tile("mint", "Haldi mornings"), tile("blue", "Reception"), tile("rani", "Temple visits"), tile("rack", "Everyday cotton")] }),
    makeSection("photo_strip", "strip", { photos: [photo("rani"), photo("white", "/category/apparel"), photo("blue"), photo("shop"), photo("mint"), photo("rack")] }),
  ],
  maison: () => [
    makeSection("hero", "hero", { style: "duo", title: "Made slowly. Kept forever.", subtitle: "Fine jewellery finished by hand, one piece at a time.", ctaLabel: "See the collection", photos: [photo("chain"), photo("ring")] }),
    makeSection("scrolling_words", "words", { words: ["Pearl", "Gold", "Sapphire"] }),
    makeSection("tile_mosaic", "tiles", { title: "The collection", tiles: [tile("pearls", "Pearls"), tile("band", "Rings"), tile("earrings", "Earrings")] }),
    makeSection("photo_strip", "strip", { title: "In our hands", photos: [photo("chain"), photo("band"), photo("pearls")] }),
  ],
  living: () => [makeSection("tile_mosaic", "tiles", { tiles: [tile("room", "Rooms that feel lived in"), tile("chair", "Reading corners"), tile("sofa", "Sofas"), tile("lamp", "Work from home")] }), makeSection("photo_strip", "strip")],
  /** Nothing set by the seller. */
  auto: () => [makeSection("hero", "hero", { style: "moving" }), makeSection("scrolling_words", "words"), makeSection("tile_mosaic", "tiles"), makeSection("photo_strip", "strip")],
};

/** Dev-only. Puts photos on the fixture's products and shows the photo sections of one mockup layout, or null. */
export function withPremiumSample<T extends StorePayload>(store: T, name: string | undefined, photos: boolean): T | null {
  const sections = name ? SAMPLES[name]?.() : undefined;
  if (!sections || !store.layout) return null;
  const names = Object.keys(PHOTO) as Name[];
  const items = store.products.items.map((product, index) => ({ ...product, imageUrls: photos ? [url(names[index % names.length])] : [] }));
  const all = [...sections, makeSection("catalog", "catalog")];
  return {
    ...store,
    products: { ...store.products, items },
    layout: { ...store.layout, sections: all },
    sectionProducts: withAutoProducts({}, { sections: all, isPage: false, featured: [], newest: items }),
  };
}
