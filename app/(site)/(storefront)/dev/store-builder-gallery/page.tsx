import { notFound } from "next/navigation";
import { GalleryFixture, type GalleryParams } from "./gallery-fixture";

export const dynamic = "force-dynamic";

/** Dev-only. Renders the Store Builder Themes & Layouts gallery with sample data for visual review (`?tab=layouts` for layouts). `&photos=0` gives the products no photos, `&cover=1` adds a live cover, `&brand=1` gives the store its own brand colours, `&draft=<layout id>` starts from another layout. Applying keeps the design in the window until it is reloaded. */
export default async function StoreBuilderGalleryFixturePage({ searchParams }: { searchParams: Promise<GalleryParams> }) {
  if (process.env.NODE_ENV === "production") notFound();
  return <GalleryFixture params={await searchParams} />;
}
