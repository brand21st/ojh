import { describe, expect, it } from "vitest";
import { importNotes } from "./store-import-notes";

const none = { source: "shopify" as const, grouped: 0, notGrouped: 0, groupErrors: 0, partlyRead: 0 };

describe("store import notes", () => {
  it("says nothing when there is nothing to say", () => {
    expect(importNotes(none)).toEqual([]);
  });

  it("counts grouped products", () => {
    expect(importNotes({ ...none, grouped: 1 })).toEqual(["Grouped 1 product."]);
    expect(importNotes({ ...none, grouped: 12 })).toEqual(["Grouped 12 products."]);
  });

  it("does not claim that a product left out of grouping is listed on its own", () => {
    expect(importNotes({ ...none, notGrouped: 1 })).toEqual(["1 store product has sizes or colours that were not grouped. Check it in Inventory."]);
    expect(importNotes({ ...none, notGrouped: 3 })).toEqual(["3 store products have sizes or colours that were not grouped. Check them in Inventory."]);
  });

  it("suggests importing again after an error", () => {
    expect(importNotes({ ...none, groupErrors: 2 })).toEqual(["2 store products could not be grouped because of an error. Import again to retry."]);
  });

  it("says how many variants were read", () => {
    expect(importNotes({ ...none, partlyRead: 1 })).toEqual(["Only the first 50 variants of 1 store product were read."]);
    expect(importNotes({ ...none, source: "woocommerce", partlyRead: 2 })).toEqual(["Only the first 100 variants of 2 store products were read."]);
  });
});
