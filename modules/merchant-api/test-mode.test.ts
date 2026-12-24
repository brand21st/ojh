import { afterEach, describe, expect, it } from "vitest";
import { hmacSha256, safeEqual } from "@/lib/security/crypto";
import {
  isMerchantSandboxOpen,
  isMerchantWebhookModeOpen,
  isMerchantWebhooksOpenForOrg,
} from "@/modules/merchant-api/flags";
import { merchantKeyMode, mintMerchantApiKey, parseMerchantApiKey } from "@/modules/merchant-api/keys";

const ORG = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  delete process.env.MERCHANT_API_SANDBOX_ENABLED;
  delete process.env.MERCHANT_API_ORG_ALLOWLIST;
  delete process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST;
});

describe("test mode keys", () => {
  it("binds the mode to the hashed key, so a test key cannot be passed off as live", () => {
    const minted = mintMerchantApiKey("test");
    expect(minted.keyPrefix).toMatch(/^pb_test_/);
    expect(merchantKeyMode(minted.keyPrefix)).toBe("test");
    expect(parseMerchantApiKey(minted.fullKey)?.mode).toBe("test");
    const forged = minted.fullKey.replace("pb_test_", "pb_live_");
    expect(parseMerchantApiKey(forged)?.mode).toBe("live");
    expect(safeEqual(hmacSha256(forged), minted.secretHash)).toBe(false);
  });
});

describe("test mode access", () => {
  it("opens test mode to every workspace until the kill switch is set", () => {
    process.env.MERCHANT_API_ORG_ALLOWLIST = "";
    expect(isMerchantSandboxOpen()).toBe(true);
    expect(isMerchantWebhookModeOpen(ORG, "test")).toBe(true);
    expect(isMerchantWebhookModeOpen(ORG, "live")).toBe(false);
    process.env.MERCHANT_API_SANDBOX_ENABLED = "false";
    expect(isMerchantSandboxOpen()).toBe(false);
    expect(isMerchantWebhookModeOpen(ORG, "test")).toBe(false);
  });

  it("opens live webhooks for every workspace with *", () => {
    process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = "*";
    expect(isMerchantWebhooksOpenForOrg(ORG)).toBe(true);
  });
});
