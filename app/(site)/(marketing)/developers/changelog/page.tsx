import type { Metadata } from "next";
import { DocsHeader } from "@/app/(site)/(marketing)/developers/docs-ui";
import { marketingMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = marketingMetadata({
  title: "Merchant API changelog",
  description: "Documented Merchant API and webhook platform changes. Production deploy is separate from this listing.",
  path: "/developers/changelog",
});

export default function ChangelogPage() {
  return (
    <>
      <DocsHeader
        kicker="History"
        title="Changelog"
        description="Documented Merchant API and webhook platform changes."
      />

      <article className="mb-6 rounded-2xl border border-border bg-white p-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-brand">2026-12-25</p>
        <h2 className="mt-1 text-lg font-semibold text-ink">MCP server for ChatGPT and Claude</h2>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-[15px] leading-7 text-zinc-600">
          <li>Ask about orders, parcels, revenue and rates from ChatGPT or Claude, or export a report. View-only.</li>
          <li>It is open to every workspace. You do not need an API key.</li>
          <li>The MCP server page lists every tool, the limits and what the AI app can see.</li>
        </ul>
      </article>

      <article className="mb-6 rounded-2xl border border-border bg-white p-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-brand">2026-12-24</p>
        <h2 className="mt-1 text-lg font-semibold text-ink">Live access for everyone and a skill file for AI tools</h2>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-[15px] leading-7 text-zinc-600">
          <li>Live API keys and live webhooks are now open to every workspace.</li>
          <li>postbus-skill.md teaches Claude Code, Cursor, Codex, Gemini and ChatGPT how to use the API.</li>
          <li>The Build with AI page has setup steps and a list of checks.</li>
          <li>The docs now say to wait for booked_at instead of the BOOKED status. The API has not changed.</li>
        </ul>
      </article>

      <article className="mb-6 rounded-2xl border border-border bg-white p-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-brand">2026-12-23</p>
        <h2 className="mt-1 text-lg font-semibold text-ink">Test mode, rates and PIN codes</h2>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-[15px] leading-7 text-zinc-600">
          <li>Test keys (pb_test_) for building without real orders or India Post bookings.</li>
          <li>POST /rates and GET /pincodes/{"{pincode}"}, with the new rates:read permission.</li>
          <li>Test webhook endpoints. Test events have livemode set to false.</li>
          <li>GET /me now returns the key&apos;s mode.</li>
          <li>The OpenAPI file now includes request and response fields.</li>
          <li>Existing live keys and routes work as before.</li>
        </ul>
      </article>

      <article className="rounded-2xl border border-border bg-white p-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-brand">2026-10-18</p>
        <h2 className="mt-1 text-lg font-semibold text-ink">Webhook platform and public docs</h2>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-[15px] leading-7 text-zinc-600">
          <li>Public documentation at /developers.</li>
          <li>Webhook subscription routes under /api/merchant/v1/webhook-subscriptions.</li>
          <li>Signed envelope version 2026-10-18 with SSRF-hardened delivery.</li>
          <li>Existing REST order, shipment, tracking, and label routes are unchanged.</li>
        </ul>
      </article>

    </>
  );
}
