const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Off unless AI_CONNECT_ENABLED is exactly "true". Off hides every connector address (404). */
export function isAiConnectEnabled() {
  return process.env.AI_CONNECT_ENABLED?.trim().toLowerCase() === "true";
}

/** Empty AI_CONNECT_ORG_ALLOWLIST opens no workspace. `*` or `all` opens every workspace. */
export function isAiConnectOpenForOrg(organizationId?: string | null) {
  if (!isAiConnectEnabled() || !organizationId) return false;
  const raw = process.env.AI_CONNECT_ORG_ALLOWLIST?.trim().toLowerCase() ?? "";
  if (raw === "*" || raw === "all") return true;
  return raw
    .split(/[,\s]+/)
    .filter((value) => UUID.test(value))
    .includes(organizationId.toLowerCase());
}
