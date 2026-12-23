import type { Metadata } from "next";
import { CodeBlock } from "@/app/(site)/(marketing)/developers/docs-code";
import { DocsHeader, DocsSection, DocsTable, Endpoint, InlineCode, Note } from "@/app/(site)/(marketing)/developers/docs-ui";
import { marketingMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = marketingMetadata({
  title: "Test mode for the Merchant API",
  description: "Build and test your PostBus integration with a pb_test_ key. No real orders and no India Post bookings.",
  path: "/developers/testing",
});

const FLOW = `export POSTBUS_API_KEY="YOUR_TEST_KEY"
BASE="https://www.postbus.in/api/merchant/v1"

# 1. Create a test order. Copy data.id from the response.
curl -X POST "$BASE/orders" \\
  -H "Authorization: Bearer $POSTBUS_API_KEY" \\
  -H "Idempotency-Key: test-1001-create" \\
  -H "Content-Type: application/json" \\
  -d '{
    "customer": { "name": "Asha Rao", "phone": "9876543210" },
    "shipping_address": { "line1": "12 MG Road", "city": "Bengaluru", "state": "Karnataka", "pincode": "560001" },
    "line_items": [{ "title": "Notebook", "quantity": 1, "unit_price": 199 }]
  }'

# 2. Book it. Copy data.shipments[0].id from the response.
curl -X POST "$BASE/orders/ORDER_ID/book" \\
  -H "Authorization: Bearer $POSTBUS_API_KEY" \\
  -H "Idempotency-Key: test-1001-book" \\
  -H "Content-Type: application/json" \\
  -d '{ "weight_grams": 500 }'

# 3. Move tracking forward.
curl -X POST "$BASE/sandbox/shipments/SHIPMENT_ID/advance" \\
  -H "Authorization: Bearer $POSTBUS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "status": "DELIVERED" }'`;

export default function TestingDocsPage() {
  return (
    <>
      <DocsHeader
        kicker="Getting started"
        title="Test mode"
        description="Use a test key to build your integration. Test orders are never real, never appear in your dashboard orders, and are never sent to India Post."
      />

      <DocsSection title="How it works">
        <p>
          The key decides the mode. A key that starts with <InlineCode>pb_test_</InlineCode> only sees test data. A key
          that starts with <InlineCode>pb_live_</InlineCode> only sees real data. The base URL, routes and request fields
          are the same, so going live means changing the key.
        </p>
        <p>
          Create a test key in Dashboard → Integrations → Developer API. You can also send test requests from the Try it
          tab there, without writing code.
        </p>
      </DocsSection>

      <DocsSection title="Run a full test">
        <CodeBlock samples={[{ label: "cURL", code: FLOW }]} />
      </DocsSection>

      <DocsSection title="What is different in test mode">
        <DocsTable
          columns={["Item", "In test mode"]}
          monoFirst={false}
          rows={[
            ["Order numbers", <InlineCode key="a">TEST-123456</InlineCode>],
            ["Barcodes", "Start with TT. They do not exist at India Post, so tracking_url is null."],
            ["Booking", "The reply says QUEUED, as in live mode. The next read shows BOOKED or FAILED."],
            ["Failed booking", "Send the order to PIN code 999999."],
            ["Labels", "A real PDF marked as a test. It cannot be used for posting."],
            ["Rates", "Made-up prices that stay the same for the same parcel."],
            ["PIN code lookup", "Real data."],
            ["Webhooks", "Only endpoints created in test mode get test events. The envelope has livemode set to false."],
            ["Storage", "Up to 500 test orders in a workspace."],
          ]}
        />
      </DocsSection>

      <DocsSection title="Test-only routes">
        <div className="space-y-3">
          <Endpoint
            method="POST"
            path="/api/merchant/v1/sandbox/shipments/{shipmentId}/advance"
            scope="shipments:book"
            purpose="Set status to IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED, NDR or RTO. DELIVERED and RTO are final."
          />
          <Endpoint
            method="DELETE"
            path="/api/merchant/v1/sandbox/data"
            scope="orders:write"
            purpose="Deletes every test order and test shipment in the workspace. Real data is not affected."
          />
        </div>
        <p>A live key gets a 404 on these routes.</p>
      </DocsSection>

      <DocsSection title="Go live">
        <ol className="list-decimal space-y-2 pl-5">
          <li>Connect your India Post account and check your pickup address in PostBus.</li>
          <li>Create a live key. If the dashboard says live access is off, ask PostBus support to turn it on.</li>
          <li>Replace the test key on your server. Add your webhook address again in live mode.</li>
          <li>Create and book one real order, then check it in your PostBus dashboard.</li>
        </ol>
        <Note tone="warn" title="Live bookings are real">
          With a live key, booking an order sends it to India Post.
        </Note>
      </DocsSection>
    </>
  );
}
