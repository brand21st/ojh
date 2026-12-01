"use client";

import { useMemo } from "react";
import { usePathname } from "next/navigation";

/** Mirrors modules/sidekick/context.ts pageContextSchema; the server re-validates. */
export type PageContext = {
  path: string;
  entityType?: "order" | "shipment" | "manifest";
  entityId?: string;
};

const PATH_PATTERN = /^\/dashboard(\/[A-Za-z0-9_\-\[\]]+)*$/;
const ENTITY_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const PATH_MAX = 200;

const ENTITY_SECTIONS: Record<string, NonNullable<PageContext["entityType"]>> = {
  orders: "order",
  shipments: "shipment",
  manifests: "manifest",
};

/** Sub-pages that sit where an id would: /dashboard/orders/new is not an order. */
const NOT_IDS = new Set(["new", "settings", "bulk-excel", "customer-links"]);

/**
 * The page context Sidekick is asked from. `pathname` must be the bare usePathname() value; a
 * trailing slash is dropped, and anything that is not a dashboard path becomes /dashboard.
 */
export function pageContextFor(pathname: string | null | undefined): PageContext {
  let path = pathname ?? "";
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path.length > PATH_MAX || !PATH_PATTERN.test(path)) return { path: "/dashboard" };

  const segments = path.split("/").slice(2);
  if (segments.length === 2) {
    const [section, id] = segments;
    const entityType = ENTITY_SECTIONS[section];
    if (entityType && !NOT_IDS.has(id) && ENTITY_ID_PATTERN.test(id)) {
      return { path, entityType, entityId: id };
    }
  }
  return { path };
}

export function usePageContext(): PageContext {
  const pathname = usePathname();
  return useMemo(() => pageContextFor(pathname), [pathname]);
}
