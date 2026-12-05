import { notFound } from "next/navigation";
import { GalleryFixture } from "./gallery-fixture";

export const dynamic = "force-dynamic";

/** Dev-only. Renders the Store Builder Themes & Layouts gallery with sample data for visual review (`?tab=layouts` for layouts). */
export default function StoreBuilderGalleryFixturePage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <GalleryFixture />;
}
