/** Customers hear about a scan only while it is news. */
export const SCAN_NOTICE_MAX_AGE_MS = 24 * 3600 * 1000;

export function scanNoticeCutoff(now = Date.now()) {
  return new Date(now - SCAN_NOTICE_MAX_AGE_MS).toISOString();
}

/** Notices without a usable scan time are never treated as old. */
export function isScanTooOldToNotify(occurredAt: string | null | undefined, now = Date.now()) {
  const at = Date.parse(occurredAt ?? "");
  return !Number.isNaN(at) && now - at > SCAN_NOTICE_MAX_AGE_MS;
}

/**
 * One sync can bring a parcel's whole scan history. The customer gets one
 * message for it: the delivery if there is one, else the newest scan.
 */
export function noticeToSend<T extends { event: string; occurredAt: string }>(notices: T[], now = Date.now()): T[] {
  const recent = notices.filter((notice) => !isScanTooOldToNotify(notice.occurredAt, now));
  const delivered = recent.filter((notice) => notice.event === "delivered");
  const candidates = delivered.length ? delivered : recent;
  if (!candidates.length) return [];
  return [
    candidates.reduce((newest, notice) =>
      Date.parse(notice.occurredAt) >= Date.parse(newest.occurredAt) ? notice : newest
    ),
  ];
}
