import { describe, expect, it } from "vitest";
import { gstHint } from "@/components/ai-accountant/gst-hint";

const GSTIN = "32ABCDE1234F1Z5";
const gst = (extra: Partial<Parameters<typeof gstHint>[0]> = {}) => ({ registered: true, payablePaise: 100, ordersLeftOut: 0, ...extra });

describe("gstHint", () => {
  it("asks for what is missing before promising an amount", () => {
    expect(gstHint(gst({ registered: null, payablePaise: null }), null)).toBe("GST registration not confirmed");
    expect(gstHint(gst({ registered: false, payablePaise: null }), null)).toBe("Not registered for GST");
    expect(gstHint(gst({ payablePaise: null }), null)).toBe("Add your GSTIN");
    expect(gstHint(gst({ payablePaise: null }), GSTIN)).toBe("Worked out in the next update");
    // The status is still loading.
    expect(gstHint(gst({ payablePaise: null }), undefined)).toBe("Worked out in the next update");
  });

  it("says how many orders the amount leaves out", () => {
    expect(gstHint(gst(), GSTIN)).toBe("Estimate from the last update");
    expect(gstHint(gst({ ordersLeftOut: 1 }), GSTIN)).toBe("1 order is left out of this estimate");
    expect(gstHint(gst({ ordersLeftOut: 15 }), GSTIN)).toBe("15 orders are left out of this estimate");
    expect(gstHint(gst({ ordersLeftOut: 1203 }), GSTIN)).toBe("1,203 orders are left out of this estimate");
  });
});
