import { notFound } from "next/navigation";
import { withLook, type LookParams } from "../look";
import { samplePageStore } from "./sample-store";
import { DashboardFixture, StorefrontFixture } from "./screens";

export const dynamic = "force-dynamic";

type Search = { page?: string; theme?: string; hero?: string; image?: string; screen?: string; id?: string; role?: string; full?: string } & LookParams;

/**
 * Dev-only. The store's website pages with sample data, for visual review. Nothing here talks to a database.
 * `?page=about|contact|faq|sale|home` is the public store, with `&theme=<id>` (`classic` for none), `&hero=intro|split|statement` and `&image=own|broken`. For the look, see ../look.ts.
 * `?screen=pages|editor|customize` is the dashboard with an API pretended in the browser, with `&id=<page>`, `&role=VIEWER` and `&full=1` (30 pages).
 */
export default async function StorePagesFixturePage({ searchParams }: { searchParams: Promise<Search> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { page = "about", theme, hero, image, screen, id, role, full, ...look } = await searchParams;
  if (screen) return <DashboardFixture screen={screen} id={id ?? ""} role={role ?? "OWNER"} full={full === "1"} theme={theme} />;
  const store = samplePageStore({ page, theme, hero, image });
  const layout = withLook(store.layout ?? null, look);
  return <StorefrontFixture store={{ ...store, layout, accentColor: layout?.tokens.accent ?? store.accentColor }} />;
}
