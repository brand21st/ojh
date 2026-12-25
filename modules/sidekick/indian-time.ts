const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** A saved UTC time as the merchant reads it, e.g. "2026-12-25 01:00 IST", so the model never converts. */
export function indianTime(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const time = new Date(String(value)).getTime();
  if (Number.isNaN(time)) return null;
  return `${new Date(time + IST_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ")} IST`;
}
