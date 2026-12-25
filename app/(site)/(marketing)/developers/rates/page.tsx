import type { Metadata } from "next";
import { CodeBlock } from "@/app/(site)/(marketing)/developers/docs-code";
import { DocsHeader, DocsSection, DocsTable, Endpoint, InlineCode, Note } from "@/app/(site)/(marketing)/developers/docs-ui";
import { marketingMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = marketingMetadata({
  title: "India Post rates and PIN code API",
  description: "Get India Post price estimates and look up the city, state and post offices for a PIN code.",
  path: "/developers/rates",
});

export default function RatesDocsPage() {
  return (
    <>
      <DocsHeader
        kicker="REST"
        title="Rates and PIN codes"
        description="Show a shipping price before you book, and check an address before you save it."
      />

      <div className="space-y-3">
        <Endpoint method="POST" path="/api/merchant/v1/rates" scope="rates:read" purpose="Gets India Post's estimated price for a parcel." />
        <Endpoint method="GET" path="/api/merchant/v1/pincodes/{pincode}" scope="rates:read" purpose="Finds the city, state and post offices for a PIN code." />
      </div>

      <DocsSection title="Get a rate">
        <CodeBlock
          samples={[
            {
              label: "cURL",
              code: `curl -X POST "https://www.postbus.in/api/merchant/v1/rates" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "destination_pincode": "560001",
    "service": "SP_INLAND_PARCEL",
    "weight_grams": 500,
    "length_cm": 20,
    "width_cm": 15,
    "height_cm": 5
  }'`,
            },
          ]}
        />
        <DocsTable
          columns={["Field", "Meaning"]}
          rows={[
            ["destination_pincode", "Required. 6 digits."],
            ["weight_grams", "Required. Whole number."],
            ["length_cm, width_cm, height_cm", "Required."],
            ["service", "SP_INLAND_PARCEL (default), SP_INLAND_DOC or BUSINESS_PARCEL."],
            ["cod_amount", "Optional. Adds the cash on delivery charge."],
            ["insurance_value", "Optional. In rupees."],
            ["proof_of_delivery", "Optional. true or false."],
            ["sender_office", "Optional. pickup or dropoff."],
          ]}
        />
        <p>
          The sender PIN code comes from the India Post account connected to your workspace. Read{" "}
          <InlineCode>total_amount</InlineCode> for the full estimate in rupees, including tax.
        </p>
        <Note title="These are estimates">
          India Post decides the final charge when it accepts the parcel. A test key returns made-up prices, so do not show
          them to customers.
        </Note>
      </DocsSection>

      <DocsSection title="Check a PIN code">
        <p>
          <InlineCode>found</InlineCode> is false when the PIN code does not exist. If the directory is down you get a 503
          error instead, so you can tell the two apart.
        </p>
        <CodeBlock
          samples={[
            {
              label: "cURL",
              code: `curl "https://www.postbus.in/api/merchant/v1/pincodes/560001" \\
  -H "Authorization: Bearer YOUR_API_KEY"`,
            },
          ]}
        />
      </DocsSection>

      <DocsSection title="Limits">
        <p>Each workspace can make 60 live rate requests and 60 PIN code requests a minute. Save results you use often.</p>
      </DocsSection>
    </>
  );
}
