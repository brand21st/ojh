import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { publicRoutes } from "@/lib/seo/routes";
import { footerLinks } from "@/lib/site-config";

const paths = publicRoutes.map((route) => route.path as string);
const groups = ["app/(site)/(marketing)", "app/(site)/(public-tracking)"];

describe("public routes", () => {
  it("lists each page once and only pages that exist", () => {
    expect(new Set(paths).size).toBe(paths.length);
    for (const route of paths) {
      expect(groups.some((group) => existsSync(path.join(process.cwd(), group, route, "page.tsx"))), route).toBe(true);
    }
  });

  it("carries a valid last-changed date", () => {
    for (const route of publicRoutes) expect(route.lastModified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("covers every page linked from the footer", () => {
    for (const link of Object.values(footerLinks).flat()) {
      const target = link.href.split(/[?#]/)[0] || "/";
      expect(paths, link.href).toContain(target);
    }
  });
});
