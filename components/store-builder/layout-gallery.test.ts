import { describe, expect, it } from "vitest";
import { findLayout } from "@/modules/storefront/layout/layouts";
import { makeSection, storeLayoutSchema } from "@/modules/storefront/layout/schema";
import { sectionsToFill } from "./layout-gallery";

describe("what a layout still needs from the merchant", () => {
  const preset = { ...findLayout("minimal")!, blocks: [{ type: "testimonials" as const }, { type: "catalog" as const }], needsContent: ["testimonials" as const] };
  const review = { name: "Asha", quote: "Lovely", rating: 5, location: "" };
  const withReviews = (...items: Array<typeof review>) => storeLayoutSchema.parse({ sections: [makeSection("testimonials", "reviews", { items })] });

  it("asks for reviews until one can be shown to shoppers", () => {
    const sample = { ...review, name: "Customer", quote: "Lovely quality and quick delivery!" };
    for (const layout of [null, withReviews(), withReviews(sample), withReviews({ ...review, quote: "" })]) {
      expect(sectionsToFill(layout, preset)).toEqual(["testimonials"]);
    }
    expect(sectionsToFill(withReviews(sample, review), preset)).toEqual([]);
  });
});
