import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn();
vi.mock("@/modules/vachat/send", () => ({
  sendVachatPlatformTemplate: (...args: unknown[]) => send(...args),
  vachatRecipientE164: (raw: string) => `+91${raw.replace(/\D/g, "").slice(-10)}`,
}));
vi.mock("@/modules/vachat/logs", () => ({ upsertVachatNotificationLog: vi.fn() }));
vi.mock("@/modules/vachat/platform-config", () => ({
  getPlatformVachatConfig: vi.fn(async () => ({})),
  isPlatformVachatActive: () => true,
}));
vi.mock("@/modules/onboarding/analytics", () => ({ captureOnboardingAnalytics: async () => undefined }));

import { deliverFollowup, dueFollowups, FOLLOWUP_RULE_KEYS, inSendWindow } from "@/modules/onboarding/followups";
import type { OnboardingState } from "@/modules/onboarding/service";
import { emptyFacts, evaluateSteps } from "@/modules/onboarding/steps";

const CREATED = "2026-12-01T03:30:00Z"; // 09:00 IST
const hoursAfter = (h: number) => new Date(Date.parse(CREATED) + h * 3_600_000);
// 49h after 09:00 IST is 10:00 IST: inside the send window.
const AT_49H = hoursAfter(49);

function state(patch: Partial<OnboardingState> = {}): OnboardingState {
  const steps = evaluateSteps(emptyFacts(), {});
  return {
    enabled: true,
    canManage: true,
    steps,
    currentStep: "business_profile",
    progress: 0,
    activated: false,
    activatedAt: null,
    showWelcome: true,
    welcomeAnswers: null,
    welcomeCompletedAt: null,
    preferredLanguage: "en",
    demoMode: false,
    whatsappOptOut: false,
    ...patch,
  };
}

const templates = Object.fromEntries(FOLLOWUP_RULE_KEYS.map((k) => [k, { name: `tpl_${k}`, language: "en" }]));

function due(patch: Partial<Parameters<typeof dueFollowups>[0]> = {}) {
  return dueFollowups({
    now: AT_49H,
    orgCreatedAt: CREATED,
    blockedSince: null,
    state: state(),
    alreadySent: new Set(),
    optOut: false,
    paused: false,
    templates,
    ...patch,
  });
}

describe("inSendWindow", () => {
  it("allows 09:00-20:00 IST only", () => {
    expect(inSendWindow(new Date("2026-12-01T03:30:00Z"))).toBe(true); // 09:00 IST
    expect(inSendWindow(new Date("2026-12-01T14:29:00Z"))).toBe(true); // 19:59 IST
    expect(inSendWindow(new Date("2026-12-01T14:30:00Z"))).toBe(false); // 20:00 IST
    expect(inSendWindow(new Date("2026-12-01T16:00:00Z"))).toBe(false); // 21:30 IST
  });
});

describe("dueFollowups", () => {
  it("returns the welcome and credentials nudges at 49h", () => {
    expect(due()).toEqual(["welcome_incomplete_24h", "credentials_pending_48h"]);
  });

  it("sends nothing at night", () => {
    expect(due({ now: new Date("2026-12-03T16:00:00Z") })).toEqual([]);
  });

  it("sends nothing to activated, opted-out or paused workspaces", () => {
    expect(due({ state: state({ activated: true }) })).toEqual([]);
    expect(due({ optOut: true })).toEqual([]);
    expect(due({ paused: true })).toEqual([]);
  });

  it("never repeats a rule and skips rules with no template", () => {
    expect(due({ alreadySent: new Set(["welcome_incomplete_24h"]) })).toEqual(["credentials_pending_48h"]);
    expect(due({ templates: { ...templates, credentials_pending_48h: undefined } })).toEqual(["welcome_incomplete_24h"]);
  });

  it("does not nudge too early", () => {
    expect(due({ now: hoursAfter(10) })).toEqual([]);
  });

  it("never sends setup nudges to a workspace that was activated or has booked", () => {
    expect(due({ state: state({ activated: false, activatedAt: "2026-12-02T00:00:00Z" }) })).toEqual([]);
    const booked = evaluateSteps({ ...emptyFacts(), shipments: { booked: 3, inFlight: 0 } }, {});
    expect(due({ state: state({ steps: booked }) })).toEqual([]);
  });

  it("waits 24 hours from when a step became blocked, not from the last completion", () => {
    const blocked = evaluateSteps({ ...emptyFacts(), barcode: { activeRanges: 1, usableRanges: 0 } }, {});
    const now = hoursAfter(240);
    const others = new Set(["welcome_incomplete_24h", "credentials_pending_48h", "awb_pending_72h"]);
    const base = { now, state: state({ steps: blocked }), alreadySent: others };
    expect(due({ ...base, blockedSince: new Date(now.getTime() - 3_600_000).toISOString() })).toEqual([]);
    expect(due({ ...base, blockedSince: null })).toEqual([]);
    expect(due({ ...base, blockedSince: new Date(now.getTime() - 25 * 3_600_000).toISOString() })).toEqual(["blocked_step_24h"]);
  });
});

describe("deliverFollowup", () => {
  beforeEach(() => send.mockReset());

  function fakeAdmin(insertError: { code: string; message: string } | null) {
    const updates: unknown[] = [];
    const admin = {
      from: vi.fn((table: string) => {
        if (table === "onboarding_followups") {
          return {
            insert: vi.fn(() => ({
              select: () => ({ maybeSingle: () => Promise.resolve({ data: insertError ? null : { id: "f1" }, error: insertError }) }),
            })),
            update: vi.fn((patch: unknown) => {
              updates.push(patch);
              return { eq: () => Promise.resolve({ error: null }) };
            }),
          };
        }
        if (table === "organization_members") {
          return {
            select: () => ({
              eq: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: { user_id: "u1" } }) }) }) }) }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            select: () => ({
              eq: () => ({ maybeSingle: () => Promise.resolve({ data: { whatsapp_number: "9876543210", full_name: "Asha K" } }) }),
            }),
          };
        }
        throw new Error(`unexpected table ${table}`);
      }),
    };
    return { admin, updates };
  }

  it("sends nothing when the dedupe row already exists", async () => {
    const { admin } = fakeAdmin({ code: "23505", message: "duplicate key" });
    const result = await deliverFollowup(admin as never, "org-1", "welcome_incomplete_24h", { name: "tpl", language: "en" });
    expect(result).toEqual({ sent: false, reason: "already_sent" });
    expect(send).not.toHaveBeenCalled();
  });

  it("sends once and records it", async () => {
    send.mockResolvedValue({ messageId: "m1" });
    const { admin, updates } = fakeAdmin(null);
    const result = await deliverFollowup(admin as never, "org-1", "credentials_pending_48h", { name: "tpl", language: "ml" });
    expect(result).toEqual({ sent: true });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "+919876543210", templateName: "tpl", language: "ml", bodyParams: ["Asha"] }));
    expect(updates.at(-1)).toMatchObject({ status: "sent" });
  });
});
