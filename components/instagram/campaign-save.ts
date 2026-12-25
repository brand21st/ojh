import { sameContent } from "@/components/instagram/campaign-form";
import { CAMPAIGNS, statusNow } from "@/components/instagram/campaign-parts";
import { refusal } from "@/components/instagram/shared";
import { ApiError, api } from "@/lib/hooks/use-api";
import type { CampaignDetail } from "@/modules/instagram/campaign-dashboard";
import type { CampaignInput } from "@/modules/instagram/campaign-rules";

/** Saves a campaign without writing over what someone else changed, also when an answer is lost. */

export const read = (id: string) => api<CampaignDetail>(`${CAMPAIGNS}/${id}`);
export const send = (path: string, method: string, body: object) => api<CampaignDetail>(`${CAMPAIGNS}${path}`, { method, body: JSON.stringify(body) });

type Stored =
  | { saved: CampaignDetail }
  /** `newer`: what is there instead. `unchecked`: it may be saved, and nobody could tell. */
  | { failed: unknown; newer?: CampaignDetail; unchecked?: boolean };
export class NotStored extends Error {
  constructor(readonly result: Exclude<Stored, { saved: CampaignDetail }>) {
    super();
  }
}

/** Also "gone", or null when it cannot be read. */
const find = (id: string) => read(id).catch((error: unknown) => (error instanceof ApiError && error.status === 404 ? ("gone" as const) : null));
/** Without a clear refusal it may have been done. */
const isLost = (error: unknown) => !(error instanceof ApiError && error.status < 500);
export const isOver = (campaign: CampaignDetail) => !campaign.current || ["ended", "archived"].includes(statusNow(campaign));
/** Only paused or resumed since. A launch counts as a change: text meant for a draft must not go live by itself. */
export const sameVersion = (a: CampaignDetail, b: CampaignDetail) => sameContent(a, b) && !a.launchedAt === !b.launchedAt;

/** Saves over `base`, the version the seller's text began with. When that fails, it looks at what the server has first. */
export async function update(input: CampaignInput, base: CampaignDetail, again = true): Promise<Stored> {
  try {
    return { saved: await send(`/${base.id}`, "PATCH", { ...input, updatedAt: base.updatedAt }) };
  } catch (failed) {
    const lost = isLost(failed);
    if (!lost && refusal(failed).reason !== "changed") return { failed };
    const now = await find(base.id);
    if (!now) return { failed, unchecked: lost };
    if (now === "gone") return { failed };
    if (sameContent(now, input)) return { saved: now };
    return !lost && again && sameVersion(now, base) ? update(input, now, false) : { failed, newer: now };
  }
}

/**
 * Creates the campaign `id`. An earlier try can have made it: then that one is changed, but only while nobody else touched it.
 * `before`: what this form last sent. `renew` gives another id, for when the campaign with this one is over or gone.
 */
export async function create(input: CampaignInput, id: string, before: CampaignInput | null, renew: (() => string) | null): Promise<Stored> {
  try {
    return { saved: await send("", "POST", { id, ...input }) };
  } catch (failed) {
    const lost = isLost(failed);
    if (!lost && refusal(failed).reason !== "changed") return { failed };
    const now = await find(id);
    if (!now) return { failed, unchecked: true };
    if (now === "gone" && lost) return { failed };
    if (now === "gone" || isOver(now)) return renew ? create(input, renew(), null, null) : { failed };
    if (sameContent(now, input)) return { saved: now };
    const untouched = !now.launchedAt && (now.updatedAt === now.createdAt || (before !== null && sameContent(now, before)));
    return untouched ? update(input, now) : { failed, newer: now };
  }
}
