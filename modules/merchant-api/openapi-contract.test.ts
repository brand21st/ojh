import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { publicOrderDto, publicShipmentDto, publicTrackingDto } from "@/modules/merchant-api/dto";
import {
  MERCHANT_V1_ROUTES,
  merchantOpenApiDocument,
  merchantOpenApiYaml,
} from "@/modules/merchant-api/openapi-document";
import { quoteSandboxRate } from "@/modules/merchant-api/rates";
import { MERCHANT_API_SCOPES } from "@/modules/merchant-api/scopes";

describe("Merchant API OpenAPI contract", () => {
  it("lists every documented route and keeps methods unique per path", () => {
    const spec = merchantOpenApiDocument();
    for (const route of MERCHANT_V1_ROUTES) {
      const pathItem = spec.paths[route.path] as Record<string, unknown> | undefined;
      expect(pathItem, route.path).toBeTruthy();
      expect(pathItem?.[route.method.toLowerCase()], `${route.method} ${route.path}`).toBeTruthy();
    }
  });

  it("does not document DELETE /orders", () => {
    expect(MERCHANT_V1_ROUTES.some((route) => route.method === "DELETE" && route.path.startsWith("/orders"))).toBe(
      false
    );
  });

  it("rejects production-looking secrets in merchant docs", () => {
    const files = [
      "docs/merchant-api/POSTBUS_API_REFERENCE.md",
      "docs/merchant-api/GOOGLE_APPS_SCRIPT_EXAMPLE.md",
      "docs/merchant-api/POSTBUS_AI_INTEGRATION_GUIDE.md",
      "docs/merchant-api/ENDPOINT_INVENTORY.md",
      "docs/merchant-api/openapi.yaml",
    ];
    for (const file of files) {
      const text = readFileSync(join(process.cwd(), file), "utf8");
      expect(text).not.toMatch(/pb_live_[a-f0-9]{16}_[a-f0-9]{32}/i);
      expect(text).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY=\S+/);
    }
  });

  it("documents exactly the fields the live API returns", () => {
    const schemas = merchantOpenApiDocument().components.schemas as unknown as Record<string, { properties: object }>;
    const documented = (name: string) => Object.keys(schemas[name].properties).filter((key) => key !== "test").sort();
    expect(documented("Order")).toEqual(Object.keys(publicOrderDto({})).sort());
    expect(documented("Shipment")).toEqual(Object.keys(publicShipmentDto({})).sort());
    expect(documented("Tracking")).toEqual(Object.keys(publicTrackingDto({})).sort());
    const rate = quoteSandboxRate({ destination_pincode: "560001", weight_grams: 500, length_cm: 20, width_cm: 15, height_cm: 5 });
    expect(documented("Rate")).toEqual(Object.keys(rate).sort());
  });

  it("uses real permissions, resolvable references and unique operation ids", () => {
    const spec = merchantOpenApiDocument();
    for (const route of MERCHANT_V1_ROUTES) expect(["any", ...MERCHANT_API_SCOPES]).toContain(route.scope);
    const refs = [...JSON.stringify(spec).matchAll(/"#\/components\/schemas\/(\w+)"/g)].map((match) => match[1]);
    for (const name of refs) expect(spec.components.schemas).toHaveProperty(name);
    const ids = Object.values(spec.paths).flatMap((path) =>
      Object.values(path).map((operation) => (operation as { operationId: string }).operationId)
    );
    expect(new Set(ids).size).toBe(MERCHANT_V1_ROUTES.length);
  });

  it("keeps fields with a default optional in requests", () => {
    const rates = merchantOpenApiDocument().paths["/rates"].post as {
      requestBody: { content: { "application/json": { schema: { required: string[] } } } };
    };
    const { required } = rates.requestBody.content["application/json"].schema;
    expect(required).toContain("destination_pincode");
    expect(required).not.toContain("service");
  });

  it("matches the committed openapi.yaml", async () => {
    // Refresh it with: npx vitest run modules/merchant-api/openapi-contract.test.ts -u
    await expect(merchantOpenApiYaml()).toMatchFileSnapshot(join(process.cwd(), "docs/merchant-api/openapi.yaml"));
  });
});
