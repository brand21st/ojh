import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { StoreBaseProvider } from "./store-base";
import { StorefrontFooter } from "./storefront-footer";

const footer = marketplaceFixture.footer!;
const render = (pages: typeof footer.pages, basePath = "/store/samanga") =>
  renderToStaticMarkup(
    <StoreBaseProvider workspace="samanga" basePath={basePath}>
      <StorefrontFooter footer={{ ...footer, pages }} />
    </StoreBaseProvider>
  );

it("groups page links under Pages, at the store's own address", () => {
  const pages = [{ label: "About us", href: "/store/samanga/pages/about" }];
  expect(render(pages)).toContain(">Pages</h2>");
  expect(render(pages)).toContain('href="/store/samanga/pages/about"');
  expect(render(pages, "")).toContain('href="/pages/about"');
});

it("shows a footer loaded before it had pages", () => {
  const old: Partial<typeof footer> = { ...footer };
  delete old.pages;
  const html = renderToStaticMarkup(<StorefrontFooter footer={old as typeof footer} />);
  expect(html).toContain(">Shop</h2>");
  expect(html).not.toContain(">Pages</h2>");
});

it("shows no Pages heading without links", () => {
  expect(render([])).not.toContain("Pages");
});
