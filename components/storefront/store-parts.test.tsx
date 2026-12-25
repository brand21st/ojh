// @vitest-environment happy-dom
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { applyLayoutPreset, STORE_LAYOUTS } from "@/modules/storefront/layout/layouts";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { StoreApp } from "./store-app";
import { partsOf } from "./store-parts";
import type { StorePayload } from "./store-types";

const HERE = path.resolve("components/storefront");
/** Loaded on their own, by the stores that show them. */
const APART = /^(premium-(photo|product|story)-sections|premium-pieces|profile-sections|store-arrivals)\.tsx$|^(premium\.module|profile\.module|store-arrivals)\.css$/;

/** The files that come with a file: what it imports, but not what it loads with import() or only takes types from. */
function imported(file: string): string[] {
  if (file.endsWith(".css")) return [];
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  return source.statements.flatMap((statement) => {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) return [];
    if (ts.isExportDeclaration(statement) ? statement.isTypeOnly : statement.importClause?.isTypeOnly) return [];
    const named = ts.isImportDeclaration(statement) && !statement.importClause?.name ? statement.importClause?.namedBindings : undefined;
    if (named && ts.isNamedImports(named) && named.elements.length && named.elements.every((element) => element.isTypeOnly)) return [];
    const name = (statement.moduleSpecifier as ts.StringLiteral).text;
    if (!/^(\.|@\/)/.test(name)) return [];
    const base = name.startsWith("@/") ? path.resolve(name.slice(2)) : path.resolve(path.dirname(file), name);
    const found = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end).find((one) => existsSync(one) && statSync(one).isFile());
    if (!found) throw new Error(`${file} imports ${name}, which was not found`);
    return [found];
  });
}

it.each(["marketplace-home.tsx", "store-app.tsx", "store-sections.tsx", "store-policy-screen.tsx"])("%s brings no code or styles that only some stores use", (start) => {
  const from = new Map<string, string>([[path.join(HERE, start), ""]]);
  for (const [file] of from) for (const next of imported(file)) if (!from.has(next)) from.set(next, file);
  expect(from.size).toBeGreaterThan(5);
  const chain = (file: string): string => (from.get(file) ? `${chain(from.get(file)!)} > ` : "") + path.basename(file);
  expect([...from.keys()].filter((file) => path.dirname(file) === HERE && APART.test(path.basename(file))).map(chain)).toEqual([]);
});

const store = (sections: LayoutSection[]): StorePayload => ({ ...marketplaceFixture, workspace: "demo", layout: { ...normalizeStoreLayout({})!, sections: [...sections, makeSection("catalog", "catalog")] } });
const strip = makeSection("photo_strip", "strip", { photos: ["/a.jpg", "/b.jpg", "/c.jpg"].map((url) => ({ url, alt: "", href: "" })) });

it("a store loads the parts it shows, and one of the first layouts loads none", () => {
  const items = marketplaceFixture.products.items.map((item) => ({ ...item, imageUrls: [`/${item.id}.jpg`] }));
  const products = { ...marketplaceFixture.products, items, featured: items.slice(0, 5) };
  expect(Object.fromEntries(STORE_LAYOUTS.map((layout) => [layout.id, [...partsOf({ ...marketplaceFixture, products, layout: applyLayoutPreset(null, layout, { look: true }) })].sort().join()]).filter(([, parts]) => parts))).toMatchInlineSnapshot(`
    {
      "cinema": "motion,photo",
      "living": "motion",
      "maison": "motion,photo,product",
      "profile": "profile",
      "runway": "motion,photo",
      "spotlight": "motion,photo,product",
      "utsav": "motion,story",
    }
  `);
  expect([...partsOf(marketplaceFixture)]).toEqual([]);
  // As saved before stores had motion.
  expect([...partsOf({ ...store([]), layout: { ...store([]).layout!, motion: undefined as never } })]).toEqual([]);
  expect([...partsOf(store([strip]))]).toEqual(["photo"]);
  expect([...partsOf(store([{ ...strip, visible: false }, makeSection("before_after", "empty")]))]).toEqual([]);
});

it("a section added to an open store appears without taking the store away", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = (payload: StorePayload) => root.render(<QueryClientProvider client={client}><StoreApp preview={payload} workspace="demo" /></QueryClientProvider>);
  const client = new QueryClient();
  await act(async () => show(store([])));
  const catalog = host.querySelector("#all-products");
  expect(catalog).not.toBeNull();
  await act(async () => show(store([strip])));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector("#section-strip img")).not.toBeNull();
  });
  expect(host.querySelector("#all-products")).toBe(catalog);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
