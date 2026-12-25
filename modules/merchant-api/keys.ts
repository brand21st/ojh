import { hmacSha256, randomToken } from "@/lib/security/crypto";
import { MERCHANT_API_SCOPES, normalizeScopes, type MerchantApiScope } from "@/modules/merchant-api/scopes";

export const MERCHANT_KEY_HASH_VERSION = "hmac-v1";
export const MERCHANT_KEY_PREFIX = "pb_live_";
export const MERCHANT_TEST_KEY_PREFIX = "pb_test_";

export type MerchantApiMode = "live" | "test";

const LOOKUP_BYTES = 8;
const SECRET_BYTES = 24;

/** The mode lives in the prefix, which is part of the hashed key, so it cannot be changed after minting. */
export function merchantKeyMode(prefix: string | null | undefined): MerchantApiMode {
  return prefix?.toLowerCase().startsWith(MERCHANT_TEST_KEY_PREFIX) ? "test" : "live";
}

export function mintMerchantApiKey(mode: MerchantApiMode = "live") {
  const prefix = mode === "test" ? MERCHANT_TEST_KEY_PREFIX : MERCHANT_KEY_PREFIX;
  const lookupId = randomToken(LOOKUP_BYTES);
  const secret = randomToken(SECRET_BYTES);
  const fullKey = `${prefix}${lookupId}_${secret}`;
  return {
    fullKey,
    lookupId,
    keyPrefix: `${prefix}${lookupId}`,
    secretHash: hmacSha256(fullKey),
    hashVersion: MERCHANT_KEY_HASH_VERSION,
  };
}

export function parseMerchantApiKey(raw: string | null | undefined) {
  const value = (raw ?? "").trim();
  const match = /^pb_(live|test)_([a-f0-9]{16})_([a-f0-9]{32,})$/i.exec(value);
  if (!match) return null;
  return { mode: match[1].toLowerCase() as MerchantApiMode, lookupId: match[2].toLowerCase(), fullKey: value };
}

export function allowedScopeList() {
  return [...MERCHANT_API_SCOPES];
}

export function scopesOrThrow(values: unknown): MerchantApiScope[] {
  const scopes = normalizeScopes(values);
  if (!scopes.length) {
    throw new Error("Select at least one API permission.");
  }
  return scopes;
}
