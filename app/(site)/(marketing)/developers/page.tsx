import type { Metadata } from "next";
import { CardLink, DocsHeader, DocsSection, InlineCode, Note } from "@/app/(site)/(marketing)/developers/docs-ui";
import { marketingMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = marketingMetadata({
  title: "PostBus Merchant API",
  description: "REST API and signed webhooks for India Post shipping. One contract for CRM, ERP, Sheets, and custom apps.",
  path: "/developers",
});

export default function DevelopersPage() {
  return (
    <>
      <DocsHeader
        kicker="Merchant API v1"
        title="Ship India Post from any app"
        description="One HTTPS contract for CRM, ERP, ecommerce, Google Sheets, n8n, Make, Zapier, and custom software. Create orders, book shipments, download labels, and receive signed webhooks."
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <CardLink
          href="/developers/quickstart"
          title="Quick start"
          body="Create a test key, then create and book your first test order."
        />
        <CardLink
          href="/developers/testing"
          title="Test mode"
          body="Build with a pb_test_ key. No real orders and no India Post bookings."
        />
        <CardLink
          href="/developers/authentication"
          title="Authentication"
          body="Test and live keys, exact scopes, rotation, and organization isolation."
        />
        <CardLink
          href="/developers/api-reference"
          title="API reference"
          body="Implemented endpoints, envelopes, errors, rate limits, and idempotency."
        />
        <CardLink
          href="/developers/rates"
          title="Rates and PIN codes"
          body="Show India Post price estimates and check addresses before you book."
        />
        <CardLink
          href="/developers/webhooks"
          title="Webhooks"
          body="HMAC-signed events after order and shipment writes. Deduplicate by event id."
        />
        <CardLink
          href="/developers/integrations"
          title="Integration guides"
          body="Sheets, CRM, ERP, websites, and HTTP automation on the same REST contract."
        />
      </div>

      <DocsSection title="Base URL">
        <p>
          Production REST lives at <InlineCode>https://www.postbus.in/api/merchant/v1</InlineCode>. The dashboard session
          API at <InlineCode>/api/v1</InlineCode> is not this API. Do not send a merchant key there.
        </p>
      </DocsSection>

      <DocsSection title="Design rules">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Creating an order does not book India Post. Booking is <InlineCode>{"POST /orders/{id}/book"}</InlineCode>.
          </li>
          <li>
            Test keys work right away. Live API access and live webhooks are turned on for each workspace separately.
          </li>
          <li>
            Webhook delivery is at-least-once. Deduplicate on the envelope <InlineCode>id</InlineCode>.
          </li>
        </ul>
      </DocsSection>

      <Note tone="info" title="Live access">
        If you receive <InlineCode>MERCHANT_API_DISABLED</InlineCode>, live access is not on for your workspace yet.
        Use a test key and ask PostBus support to turn on live access.
      </Note>
    </>
  );
}
