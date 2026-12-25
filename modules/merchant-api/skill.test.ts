import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/(site)/(marketing)/developers/postbus-skill.md/route";
import { MERCHANT_ERROR_CODES } from "@/modules/merchant-api/errors";
import { readMerchantDoc } from "@/modules/merchant-api/docs-files";
import { MERCHANT_V1_ROUTES } from "@/modules/merchant-api/openapi-document";
import { merchantCreateOrderSchema, toCreateOrderInput } from "@/modules/merchant-api/schema";
import { postbusSkillMarkdown } from "@/modules/merchant-api/skill";
import { signWebhook } from "@/modules/webhooks/sign";

const skill = postbusSkillMarkdown();

describe("PostBus skill file", () => {
  it("has frontmatter every skill loader accepts", () => {
    const [, name, description] = skill.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/) ?? [];
    expect(name).toBe("postbus");
    expect(description.length).toBeLessThanOrEqual(1024);
    // An unquoted YAML value must not contain ": " or " #".
    expect(description).not.toMatch(/: | #/);
    expect(skill.split("\n").length).toBeLessThan(500);
  });

  it("covers every route and error code, and no real key", () => {
    for (const route of MERCHANT_V1_ROUTES) expect(skill).toContain(`| ${route.method} | \`${route.path}\` |`);
    for (const code of Object.values(MERCHANT_ERROR_CODES)) expect(skill).toContain(code);
    expect(skill).not.toMatch(/pb_(live|test)_[a-f0-9]{8}/i);
    expect(skill).not.toMatch(/undefined|\[object|NaN/);
  });

  it("shows an order example the API accepts", () => {
    const json = skill.match(/Idempotency-Key: create:ERP-1001\n\n([\s\S]+?)\n```/)?.[1] ?? "";
    const input = toCreateOrderInput(merchantCreateOrderSchema.parse(JSON.parse(json)));
    expect(input.paymentStatus).toBe("COD");
  });

  it("shows signature code that accepts real PostBus signatures only", async () => {
    const source = skill.match(/```js\n([\s\S]+?)\n```/)?.[1] ?? "";
    const { isFromPostBus } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`);
    const body = '{"id":"evt_1"}';
    const headers = (timestamp: string) => ({
      "x-postbus-timestamp": timestamp,
      "x-postbus-event-id": "evt_1",
      "x-postbus-signature": `v1=${signWebhook("secret", timestamp, "evt_1", body)}`,
    });
    const now = String(Date.now());
    expect(isFromPostBus("secret", headers(now), body)).toBe(true);
    expect(isFromPostBus("wrong", headers(now), body)).toBe(false);
    expect(isFromPostBus("secret", headers(now), `${body} `)).toBe(false);
    expect(isFromPostBus("secret", headers(String(Date.now() - 6 * 60_000)), body)).toBe(false);
    expect(isFromPostBus("secret", {}, body)).toBe(false);
  });

  it("is the same file on the website, in the dashboard and in the repo", async () => {
    const response = GET();
    expect(response.headers.get("content-type")).toContain("text/markdown");
    expect(await response.text()).toBe(skill);
    expect(await readMerchantDoc("postbus-skill.md")).toBe(skill);
    // Refresh it with: npx vitest run modules/merchant-api/skill.test.ts -u
    await expect(skill).toMatchFileSnapshot(join(process.cwd(), "docs/merchant-api/postbus-skill.md"));
  });
});
