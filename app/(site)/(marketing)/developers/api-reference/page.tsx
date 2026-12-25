import type { Metadata } from "next";
import { CodeBlock } from "@/app/(site)/(marketing)/developers/docs-code";
import { DocsHeader, DocsSection, Endpoint, InlineCode, Note } from "@/app/(site)/(marketing)/developers/docs-ui";
import { marketingMetadata } from "@/lib/seo/metadata";
import { MERCHANT_ERROR_CODES } from "@/modules/merchant-api/errors";
import { MERCHANT_V1_ROUTES } from "@/modules/merchant-api/openapi-document";

export const metadata: Metadata = marketingMetadata({
  title: "Merchant API reference",
  description: "Implemented PostBus Merchant API v1 endpoints, errors, rate limits, and idempotency.",
  path: "/developers/api-reference",
});

const SUCCESS = `{
  "success": true,
  "data": {},
  "meta": { "request_id": "uuid", "api_version": "v1" }
}`;

const ERROR = `{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [{ "field": "shipping_address.pincode", "message": "Invalid" }]
  },
  "meta": { "request_id": "uuid", "api_version": "v1" }
}`;

export default function ApiReferencePage() {
  return (
    <>
      <DocsHeader
        kicker="Contract"
        title="API reference"
        description="Every Merchant API v1 route. The OpenAPI 3.1 file has all request and response fields."
      />

      <p className="mb-8 text-sm text-zinc-600">
        Spec:{" "}
        <a className="font-medium text-brand hover:text-brand-dark" href="/developers/openapi.json">
          openapi.json
        </a>
        {" · "}
        <a className="font-medium text-brand hover:text-brand-dark" href="/developers/openapi.yaml">
          openapi.yaml
        </a>
      </p>

      <DocsSection title="Success envelope">
        <p>JSON responses use this shape. Label download returns application/pdf instead.</p>
        <CodeBlock samples={[{ label: "JSON", code: SUCCESS }]} />
      </DocsSection>

      <DocsSection title="Error envelope">
        <div className="flex flex-wrap gap-1.5">
          {Object.values(MERCHANT_ERROR_CODES).map((code) => (
            <InlineCode key={code}>{code}</InlineCode>
          ))}
        </div>
        <CodeBlock samples={[{ label: "JSON", code: ERROR }]} />
      </DocsSection>

      <DocsSection title="Idempotency">
        <p>
          <InlineCode>Idempotency-Key</InlineCode> is required on create, bulk, and book. Retention is 72 hours. The same
          key with a different body returns <InlineCode>IDEMPOTENCY_CONFLICT</InlineCode>.{" "}
          <InlineCode>external_order_id</InlineCode> is unique per organization for source API.
        </p>
      </DocsSection>

      <DocsSection title="Endpoints">
        <div className="space-y-3">
          {MERCHANT_V1_ROUTES.map((route) => {
            const key = `${route.method} ${route.path}`;
            return (
              <Endpoint
                key={key}
                method={route.method}
                path={`/api/merchant/v1${route.path}`}
                scope={route.scope}
                purpose={route.purpose}
              />
            );
          })}
        </div>
      </DocsSection>

      <DocsSection title="Rate limits">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>120 requests/minute per API key</li>
          <li>300 requests/minute per organization</li>
          <li>30 booking posts/minute per key</li>
          <li>60 live rate requests/minute per organization</li>
          <li>60 PIN code requests/minute per organization</li>
          <li>100 bulk rows counted per minute toward bulk quota</li>
          <li>20 invalid-key attempts/minute per IP</li>
          <li>Payload 256 KB (512 KB bulk)</li>
        </ul>
        <p>
          HTTP 429 includes <InlineCode>Retry-After</InlineCode>.
        </p>
      </DocsSection>

      <Note tone="info" title="Status enums">
        Orders: IMPORTED, READY, PROCESSING, BOOKED, SHIPPED, IN_TRANSIT, DELIVERED, FAILED, CANCELLED. A book response
        of QUEUED or BOOKING means the job was accepted, not that India Post confirmed.
      </Note>
    </>
  );
}
