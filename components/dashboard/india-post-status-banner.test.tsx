import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { IndiaPostStatusNotice } from "@/components/dashboard/india-post-status-banner";

it("says India Post is down, since when in Indian time, and cannot be dismissed", () => {
  const html = renderToStaticMarkup(<IndiaPostStatusNotice notice={{ state: "down", since: "2026-12-25T00:45:00.000Z" }} />);
  expect(html).toMatch(/India Post is not responding<\/strong> since 25 Dec.*6:15/);
  expect(html).not.toContain("<button");
});

it("says it is working again, with the outage times, and can be dismissed", () => {
  const html = renderToStaticMarkup(
    <IndiaPostStatusNotice
      notice={{ state: "recovered", downSince: "2026-12-25T00:45:00.000Z", since: "2026-12-25T06:00:00.000Z" }}
    />
  );
  expect(html).toMatch(/working again\.<\/strong> It was down from 25 Dec.*6:15.* to 25 Dec.*11:30/);
  expect(html).toContain('aria-label="Dismiss"');
});
