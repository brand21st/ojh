function optional(value: string | undefined) {
  return value?.trim() || "";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isMerchantApiProcessEnabled() {
  return optional(process.env.MERCHANT_API_ENABLED).toLowerCase() !== "false";
}

function isAllowAllToken(value: string) {
  return value === "*" || value === "all";
}

export function merchantApiOrgAllowlist() {
  const raw = optional(process.env.MERCHANT_API_ORG_ALLOWLIST);
  if (isAllowAllToken(raw.toLowerCase())) return ["*"];
  return raw
    .split(/[,\s]+/)
    .map((value) => value.trim().toLowerCase())
    .filter((value) => UUID.test(value));
}

/** Empty allowlist disables every organization. `*` or `all` opens every workspace. Kill switch: MERCHANT_API_ENABLED=false. */
export function isMerchantApiOpenForOrg(organizationId?: string | null) {
  if (!isMerchantApiProcessEnabled()) return false;
  if (!organizationId) return false;
  const list = merchantApiOrgAllowlist();
  if (!list.length) return false;
  if (list.includes("*")) return true;
  return list.includes(organizationId.toLowerCase());
}

/**
 * Test keys and the developer console only touch merchant_sandbox_objects, so they are open to
 * every workspace. Kill switches: MERCHANT_API_ENABLED=false or MERCHANT_API_SANDBOX_ENABLED=false.
 */
export function isMerchantSandboxOpen() {
  return isMerchantApiProcessEnabled() && optional(process.env.MERCHANT_API_SANDBOX_ENABLED).toLowerCase() !== "false";
}

export function isMerchantWebhooksProcessEnabled() {
  return optional(process.env.MERCHANT_WEBHOOKS_ENABLED).toLowerCase() !== "false";
}

export function merchantWebhooksOrgAllowlist() {
  const raw = optional(process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST);
  if (isAllowAllToken(raw.toLowerCase())) return ["*"];
  return raw
    .split(/[,\s]+/)
    .map((value) => value.trim().toLowerCase())
    .filter((value) => UUID.test(value));
}

/** Empty allowlist disables live outbound webhooks for every organization. `*` or `all` opens every workspace. */
export function isMerchantWebhooksOpenForOrg(organizationId?: string | null) {
  if (!isMerchantWebhooksProcessEnabled()) return false;
  if (!organizationId) return false;
  const list = merchantWebhooksOrgAllowlist();
  if (!list.length) return false;
  if (list.includes("*")) return true;
  return list.includes(organizationId.toLowerCase());
}

export function isMerchantWebhookModeOpen(organizationId: string | null | undefined, mode: "live" | "test") {
  if (mode === "test") return Boolean(organizationId) && isMerchantWebhooksProcessEnabled() && isMerchantSandboxOpen();
  return isMerchantWebhooksOpenForOrg(organizationId);
}
