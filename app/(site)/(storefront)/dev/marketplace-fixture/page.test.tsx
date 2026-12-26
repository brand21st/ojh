import type { ReactElement } from "react";
import { expect, it } from "vitest";
import { hiddenSections } from "@/components/storefront/section-content";
import type { StorePayload } from "@/components/storefront/store-types";
import { STORE_LAYOUTS } from "@/modules/storefront/layout/layouts";
import { hasMerchantContent } from "@/modules/storefront/layout/themes";
import MarketplaceFixturePage from "./page";

const show = async (query: string) => ((await MarketplaceFixturePage({ searchParams: Promise.resolve(Object.fromEntries(new URLSearchParams(query))) })) as ReactElement<{ preview: StorePayload }>).props.preview;
const written = (store: StorePayload) => store.layout!.sections.filter((section) => section.visible && hasMerchantContent(section)).map((section) => section.type);

it.each(STORE_LAYOUTS.map((layout) => layout.id))("shows %s in every case", async (id) => {
  const layout = STORE_LAYOUTS.find((one) => one.id === id)!;
  for (const premium of layout.premium ? ["", `&premium=${id}`] : [""]) {
    const [full, products, one, nophotos, empty] = await Promise.all(["full", "products", "one", "nophotos", "empty"].map((name) => show(`theme=classic&layout=${id}${premium}&case=${name}`)));
    for (const store of [full, products, one, nophotos, empty]) expect(store.layout!.layoutId).toBe(id);
    expect([full, products, one, nophotos, empty].map((store) => store.products.items.length)).toEqual([20, 20, 1, 20, 0]);
    expect([full, products, one].every((store) => store.products.items.every((item) => item.imageUrls.length))).toBe(true);
    expect(nophotos.products.items.some((item) => item.imageUrls.length)).toBe(false);
    if (layout.premium) {
      expect([...hiddenSections(full).keys()]).toEqual([]);
      expect(written(full).length).toBeGreaterThan(0);
    }
    // The lists' own titles are the layout's.
    expect([products, empty].flatMap(written)).toEqual([]);
  }
});

it.each(["off", "gentle", "lively"])("sets Motion to %s, on a premium layout, an older one or none", async (motion) => {
  for (const query of ["", "theme=aurum", "theme=classic&layout=gallery", "theme=classic&layout=cinema&premium=cinema", "premium=maison", "layout=utsav&case=products"]) {
    expect((await show(`${query}&motion=${motion}`)).layout!.motion, query).toBe(motion);
  }
});

it("links without a case show what they did", async () => {
  expect((await show("")).layout).toBeUndefined();
  expect((await show("empty=1")).products.items).toEqual([]);
  expect((await show("theme=classic&premium=maison&count=2")).products.items).toHaveLength(2);
  expect((await show("theme=classic&layout=cinema&premium=cinema&case=nonsense")).layout!.layoutId).toBe("cinema");
});
