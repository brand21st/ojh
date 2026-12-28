import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IndiaPostSetupBox } from "@/components/orders/india-post-setup-box";
import type { IndiaPostConfig } from "@/types/api";

const me = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("@/lib/hooks/use-me", () => ({ useMe: () => me }));

const missingAll = { status: "CONNECTED", contracts: [], barcodeRanges: [] } as unknown as IndiaPostConfig;

describe("India Post setup box", () => {
  beforeEach(() => {
    me.data = { permissions: ["integrations.manage"] };
  });

  it("lists what is missing and links to the India Post page", () => {
    const html = renderToStaticMarkup(<IndiaPostSetupBox config={missingAll} />);
    expect(html).toContain("Finish your India Post setup to book parcels");
    expect(html).toContain("Add a service contract");
    expect(html).toContain("Choose your drop-off office");
    expect(html).toContain('href="/dashboard/integrations/india-post"');
  });

  it("tells other team members who to ask", () => {
    me.data = { permissions: ["orders.read"] };
    const html = renderToStaticMarkup(<IndiaPostSetupBox config={missingAll} />);
    expect(html).toContain("Ask your workspace owner or admin");
    expect(html).not.toContain("<a ");
  });

  it("is hidden while loading and when India Post is not connected", () => {
    expect(renderToStaticMarkup(<IndiaPostSetupBox config={undefined} />)).toBe("");
    expect(renderToStaticMarkup(<IndiaPostSetupBox config={{ ...missingAll, status: "NOT_CONNECTED" }} />)).toBe("");
  });
});
