/**
 * What was typed in the campaign editor and not saved, for when another page opens by itself.
 * Only in this browser tab, by workspace and campaign, and gone at sign-out. Storage can be blocked or full: then nothing is kept.
 */
const PREFIX = "postbus-unsaved-campaign:";

let signedOut = false;
/** Until the next page is loaded in full. Nothing is kept, and nothing is asked, any more. */
export const hasSignedOut = () => signedOut;

export const unsavedCampaignKey = (organizationId: string, campaignId: string) => `${PREFIX}${organizationId}:${campaignId}`;

export function readUnsavedCampaign<T>(key: string): T | null {
  try {
    return JSON.parse(window.sessionStorage.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}

export function keepUnsavedCampaign(key: string, value: unknown) {
  if (signedOut) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // An older copy would be offered as the newest.
    dropUnsavedCampaign(key);
  }
}

export function dropUnsavedCampaign(key: string) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Nothing was kept.
  }
}

/** At sign-out. */
export function dropUnsavedCampaigns() {
  signedOut = true;
  try {
    for (const key of Object.keys(window.sessionStorage)) if (key.startsWith(PREFIX)) window.sessionStorage.removeItem(key);
  } catch {
    // Nothing was kept.
  }
}
