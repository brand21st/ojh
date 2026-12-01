import { z } from "zod";
import { sidekickTool } from "@/modules/sidekick/context";

export const NAV_DESTINATIONS = [
  "orders",
  "booking_queue",
  "india_post_settings",
  "wallet",
  "billing",
  "manifests",
  "shipments",
  "team",
  "integrations",
] as const;

export type NavDestination = (typeof NAV_DESTINATIONS)[number];

/**
 * Fixed whitelist. Hrefs mirror lib/dashboard/nav.ts (the sidebar); read.test.ts fails if one drifts.
 * India Post settings is the integrations sub-page, not a sidebar entry of its own.
 */
export const NAV_LINKS: Record<NavDestination, { link: string; label: string }> = {
  orders: { link: "/dashboard/orders", label: "Orders" },
  booking_queue: { link: "/dashboard/orders/bulk-excel", label: "Bulk Excel Booking" },
  india_post_settings: { link: "/dashboard/integrations/india-post", label: "India Post settings" },
  wallet: { link: "/dashboard/wallet", label: "Wallet" },
  billing: { link: "/dashboard/billing", label: "Billing" },
  manifests: { link: "/dashboard/manifests", label: "Manifest" },
  shipments: { link: "/dashboard/shipments", label: "Shipments" },
  team: { link: "/dashboard/team", label: "Team" },
  integrations: { link: "/dashboard/integrations", label: "Integrations" },
};

export const navigateTool = sidekickTool({
  description: "Link to a PostBus dashboard page. Only the listed destinations exist.",
  schema: z.object({ destination: z.enum(NAV_DESTINATIONS) }),
  parameters: {
    type: "object",
    properties: { destination: { type: "string", enum: [...NAV_DESTINATIONS] } },
    required: ["destination"],
    additionalProperties: false,
  },
  run: async (_ctx, { destination }) => NAV_LINKS[destination],
});
