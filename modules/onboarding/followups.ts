import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError, logInfo } from "@/lib/logger";
import { onboardingScope } from "@/modules/onboarding/flag";
import { loadOnboarding, syncOnboardingProgress, toOnboardingState, type OnboardingState } from "@/modules/onboarding/service";
import type { StepKey } from "@/modules/onboarding/steps";
import { upsertVachatNotificationLog } from "@/modules/vachat/logs";
import { getPlatformVachatConfig, isPlatformVachatActive } from "@/modules/vachat/platform-config";
import { sendVachatPlatformTemplate, vachatRecipientE164 } from "@/modules/vachat/send";

export const FOLLOWUP_RULE_KEYS = [
  "welcome_incomplete_24h",
  "credentials_pending_48h",
  "awb_pending_72h",
  "first_booking_pending_5d",
  "blocked_step_24h",
] as const;
export type FollowupRuleKey = (typeof FOLLOWUP_RULE_KEYS)[number];

export const FOLLOWUP_RULE_LABELS: Record<FollowupRuleKey, string> = {
  welcome_incomplete_24h: "Welcome questions not answered after 24 hours",
  credentials_pending_48h: "India Post not connected after 48 hours",
  awb_pending_72h: "No barcode series after 72 hours",
  first_booking_pending_5d: "Set up but no booking after 5 days",
  blocked_step_24h: "A step blocked for 24 hours",
};

export type FollowupTemplate = { name: string; language: string };
export type FollowupTemplates = Partial<Record<FollowupRuleKey, FollowupTemplate | undefined>>;

export const FOLLOWUP_EVENT = "onboarding_followup";
const SWEEP_LIMIT = 25;
const LOOKBACK_DAYS = 30;
const HOUR = 3_600_000;

export function isFollowupRuleKey(value: unknown): value is FollowupRuleKey {
  return typeof value === "string" && (FOLLOWUP_RULE_KEYS as readonly string[]).includes(value);
}

export function followupDedupeKey(organizationId: string, rule: FollowupRuleKey) {
  return `onb:${organizationId}:${rule}`;
}

/** Quiet hours: send only between 09:00 and 20:00 Asia/Kolkata (UTC+5:30, no DST). */
export function inSendWindow(now: Date) {
  const minutes = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;
  return minutes >= 9 * 60 && minutes < 20 * 60;
}

function stepDone(state: OnboardingState, key: StepKey) {
  return state.steps.find((s) => s.key === key)?.status === "completed";
}

export function dueFollowups(input: {
  now: Date;
  orgCreatedAt: string;
  /** When a step first became blocked (cleared once nothing is blocked). */
  blockedSince: string | null;
  state: OnboardingState;
  alreadySent: Set<string>;
  optOut: boolean;
  paused: boolean;
  templates: FollowupTemplates;
}): FollowupRuleKey[] {
  const { now, state } = input;
  // Setup nudges are for first-time setup only: once a workspace has activated or booked, a later
  // regression (re-login failure, AWB exhausted) is shown in the app, never as a "finish setup" message.
  const established = state.activated || Boolean(state.activatedAt) || stepDone(state, "first_booking");
  if (established || input.optOut || input.paused || !inSendWindow(now)) return [];
  const age = (now.getTime() - Date.parse(input.orgCreatedAt)) / HOUR;
  if (!Number.isFinite(age)) return [];
  const blockedHours = input.blockedSince ? (now.getTime() - Date.parse(input.blockedSince)) / HOUR : 0;
  const setupDone = (["india_post_credentials", "contract_ids", "awb_series", "sender_address"] as const).every((k) =>
    stepDone(state, k)
  );

  const conditions: Record<FollowupRuleKey, boolean> = {
    welcome_incomplete_24h: age >= 24 && !state.welcomeCompletedAt && state.showWelcome,
    credentials_pending_48h: age >= 48 && !stepDone(state, "india_post_credentials"),
    awb_pending_72h: age >= 72 && !stepDone(state, "awb_series"),
    first_booking_pending_5d: age >= 120 && setupDone && !stepDone(state, "first_booking"),
    blocked_step_24h: blockedHours >= 24 && state.steps.some((s) => s.status === "blocked"),
  };
  return FOLLOWUP_RULE_KEYS.filter(
    (rule) => conditions[rule] && !input.alreadySent.has(rule) && Boolean(input.templates[rule]?.name)
  );
}

export function parseFollowupTemplates(raw: unknown): FollowupTemplates {
  const out: FollowupTemplates = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isFollowupRuleKey(key) || !value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    const name = typeof v.name === "string" ? v.name.trim() : "";
    if (!name) continue;
    out[key] = { name, language: typeof v.language === "string" && v.language.trim() ? v.language.trim() : "en" };
  }
  return out;
}

export async function loadFollowupTemplates(admin: SupabaseClient): Promise<FollowupTemplates> {
  const { data, error } = await admin.from("platform_settings").select("onboarding_followup_templates").eq("id", 1).maybeSingle();
  if (error) return {};
  return parseFollowupTemplates((data as { onboarding_followup_templates?: unknown } | null)?.onboarding_followup_templates);
}

export async function saveFollowupTemplates(admin: SupabaseClient, templates: unknown) {
  const parsed = parseFollowupTemplates(templates);
  const { error } = await admin.from("platform_settings").update({ onboarding_followup_templates: parsed }).eq("id", 1);
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not save follow-up templates.");
  return parsed;
}

async function ownerContact(admin: SupabaseClient, organizationId: string) {
  const { data: member } = await admin
    .from("organization_members")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("role", "OWNER")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  const userId = (member as { user_id?: string } | null)?.user_id;
  if (!userId) return null;
  const { data: profile } = await admin.from("profiles").select("whatsapp_number, full_name").eq("id", userId).maybeSingle();
  const p = profile as { whatsapp_number?: string | null; full_name?: string | null } | null;
  return { phone: p?.whatsapp_number?.trim() || "", firstName: p?.full_name?.trim().split(/\s+/)[0] || "there" };
}

/**
 * Sends one follow-up at most once per org and rule: the onboarding_followups insert (unique
 * dedupe_key) is claimed before anything is sent, so concurrent or repeated runs cannot double-send.
 * The recipient is the workspace owner's signup WhatsApp number.
 */
export async function deliverFollowup(
  admin: SupabaseClient,
  organizationId: string,
  rule: FollowupRuleKey,
  template: FollowupTemplate
): Promise<{ sent: boolean; reason?: string }> {
  const dedupeKey = followupDedupeKey(organizationId, rule);
  const externalRef = `postbus:onboarding:${organizationId}:${rule}`;
  const { data: claimed, error: claimError } = await admin
    .from("onboarding_followups")
    .insert({ organization_id: organizationId, rule_key: rule, dedupe_key: dedupeKey, status: "queued", vachat_external_ref: externalRef })
    .select("id")
    .maybeSingle();
  if (claimError || !claimed) {
    return { sent: false, reason: claimError?.code === "23505" ? "already_sent" : "claim_failed" };
  }
  const finish = (status: "sent" | "skipped" | "failed", reason?: string) =>
    admin.from("onboarding_followups").update({ status, reason: reason ?? null }).eq("dedupe_key", dedupeKey);

  const contact = await ownerContact(admin, organizationId);
  if (!contact?.phone) {
    await finish("skipped", "missing_phone");
    return { sent: false, reason: "missing_phone" };
  }
  let to: string;
  try {
    to = vachatRecipientE164(contact.phone);
  } catch {
    await finish("skipped", "invalid_phone");
    return { sent: false, reason: "invalid_phone" };
  }

  try {
    const result = await sendVachatPlatformTemplate({
      to,
      templateName: template.name,
      language: template.language,
      bodyParams: [contact.firstName],
    });
    await upsertVachatNotificationLog(admin, {
      organizationId,
      event: FOLLOWUP_EVENT,
      phone: to,
      externalRef,
      status: "sent",
      vachatMessageId: (result as { messageId?: string } | undefined)?.messageId,
    });
    await finish("sent");
    return { sent: true };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 240) : "send_failed";
    await upsertVachatNotificationLog(admin, { organizationId, event: FOLLOWUP_EVENT, phone: to, externalRef, status: "failed", error: message });
    await finish("failed", message);
    logError("onboarding.followup.send_failed", { organizationId, rule, message });
    return { sent: false, reason: "send_failed" };
  }
}

type FollowupContext = {
  state: OnboardingState;
  createdAt: string;
  blockedSince: string | null;
  optOut: boolean;
  paused: boolean;
  alreadySent: Set<string>;
};

async function loadFollowupContext(admin: SupabaseClient, organizationId: string, createdAt: string): Promise<FollowupContext> {
  const loaded = await loadOnboarding(admin, organizationId);
  const synced = await syncOnboardingProgress(admin, organizationId, loaded);
  const state = toOnboardingState(loaded, true);
  state.activatedAt = synced.activatedAt;
  const { data: sentRows } = await admin.from("onboarding_followups").select("rule_key").eq("organization_id", organizationId);
  return {
    state,
    createdAt,
    blockedSince: synced.blockedSince,
    optOut: Boolean(loaded.row?.whatsapp_opt_out_at),
    paused: Boolean(loaded.row?.followups_paused_at),
    alreadySent: new Set(((sentRows ?? []) as Array<{ rule_key: string }>).map((r) => r.rule_key)),
  };
}

/** Cron sweep. One message per workspace per run, newest workspaces first, capped per run. */
export async function runOnboardingFollowups(admin: SupabaseClient, options: { now?: Date; limit?: number } = {}) {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(options.limit ?? SWEEP_LIMIT, SWEEP_LIMIT));
  const scope = onboardingScope();
  if (Array.isArray(scope) && scope.length === 0) return { considered: 0, sent: 0, skipped: "disabled" as const };
  if (!inSendWindow(now)) return { considered: 0, sent: 0, skipped: "quiet_hours" as const };
  if (!isPlatformVachatActive(await getPlatformVachatConfig())) return { considered: 0, sent: 0, skipped: "platform_inactive" as const };
  const templates = await loadFollowupTemplates(admin);
  if (Object.keys(templates).length === 0) return { considered: 0, sent: 0, skipped: "no_templates" as const };

  const since = new Date(now.getTime() - LOOKBACK_DAYS * 24 * HOUR).toISOString();
  let query = admin.from("organizations").select("id, created_at").gte("created_at", since).order("created_at", { ascending: false }).limit(200);
  if (Array.isArray(scope)) query = query.in("id", scope);
  const { data: orgs } = await query;

  let considered = 0;
  let sent = 0;
  for (const org of (orgs ?? []) as Array<{ id: string; created_at: string }>) {
    if (sent >= limit) break;
    considered += 1;
    try {
      const ctx = await loadFollowupContext(admin, org.id, org.created_at);
      const [rule] = dueFollowups({
        now,
        orgCreatedAt: ctx.createdAt,
        blockedSince: ctx.blockedSince,
        state: ctx.state,
        alreadySent: ctx.alreadySent,
        optOut: ctx.optOut,
        paused: ctx.paused,
        templates,
      });
      if (!rule) continue;
      const result = await deliverFollowup(admin, org.id, rule, templates[rule]!);
      if (result.sent) sent += 1;
    } catch (error) {
      logError("onboarding.followup.org_failed", { organizationId: org.id, message: error instanceof Error ? error.message : "error" });
    }
  }
  logInfo("onboarding.followup.sweep", { considered, sent });
  return { considered, sent };
}

/** Super Admin "send now": ignores timing, still honours opt-out, templates and dedupe. */
export async function sendFollowupNow(admin: SupabaseClient, organizationId: string, ruleKey: string) {
  if (!isFollowupRuleKey(ruleKey)) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Unknown follow-up rule.");
  const templates = await loadFollowupTemplates(admin);
  const template = templates[ruleKey];
  if (!template) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Set a WhatsApp template for this follow-up first.");
  const loaded = await loadOnboarding(admin, organizationId);
  if (loaded.row?.whatsapp_opt_out_at) return { sent: false, reason: "opted_out" };
  return deliverFollowup(admin, organizationId, ruleKey, template);
}
