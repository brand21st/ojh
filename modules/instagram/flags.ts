const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Off unless INSTAGRAM_ENABLED is exactly "true". Off hides every Instagram page and address (404). */
export function isInstagramEnabled() {
  return process.env.INSTAGRAM_ENABLED?.trim().toLowerCase() === "true";
}

/** Empty INSTAGRAM_ORG_ALLOWLIST opens no workspace. `*` or `all` opens every workspace. */
export function isInstagramOpenForOrg(organizationId?: string | null) {
  if (!isInstagramEnabled() || !organizationId) return false;
  const raw = process.env.INSTAGRAM_ORG_ALLOWLIST?.trim().toLowerCase() ?? "";
  if (raw === "*" || raw === "all") return true;
  return raw
    .split(/[,\s]+/)
    .filter((value) => UUID.test(value))
    .includes(organizationId.toLowerCase());
}
