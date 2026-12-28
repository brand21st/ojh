import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IndiaPostLoginBanner } from "@/components/dashboard/india-post-login-banner";
import { shouldShowIndiaPostLoginBanner } from "@/lib/dashboard/india-post-onboarding";

const REFUSED = "India Post authentication failed. India Post said: Invalid user credentials";

describe("India Post login banner", () => {
  it.each([
    ["/dashboard/orders", REFUSED, true],
    ["/dashboard", REFUSED, true],
    ["/dashboard/integrations/india-post", REFUSED, false],
    ["/dashboard/orders", null, false],
    ["/dashboard/orders", "fetch failed", false],
  ])("on %s with %s -> %s", (pathname, lastError, expected) => {
    expect(shouldShowIndiaPostLoginBanner({ pathname, lastError })).toBe(expected);
  });

  it("links to the India Post login for someone who can manage integrations", () => {
    const html = renderToStaticMarkup(<IndiaPostLoginBanner canLogIn />);
    expect(html).toContain("Please log in to India Post again");
    expect(html).toContain('href="/dashboard/integrations/india-post#india-post-connection"');
  });

  it("tells other team members who to ask", () => {
    const html = renderToStaticMarkup(<IndiaPostLoginBanner canLogIn={false} />);
    expect(html).toContain("Ask your workspace owner or admin");
    expect(html).not.toContain("<a ");
  });
});
