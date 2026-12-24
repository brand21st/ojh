import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { toIndiaWhatsappE164 } from "@/lib/phone/india-whatsapp";
import { WATI_NOTIFY_EVENTS, type WatiNotifyEvent } from "@/modules/wati/notify";
import { postbusTrackingLink } from "@/modules/tracking-pages/host";
import { loadNoticeContext } from "@/modules/wati/send";
import { isAutoWatiEventEnabled } from "@/modules/automation/service";
import { vachatHeaders, type VachatConnectionRow } from "@/modules/vachat/service";
import {
  getPlatformVachatConfig,
  isPlatformVachatActive,
  merchantVachatRowReady,
  resolveVachatSendCredentials,
} from "@/modules/vachat/platform-config";
import {
  isPermanentVachatNotifyFailure,
  upsertVachatNotificationLog,
} from "@/modules/vachat/logs";
import { vachatAddressParam, vachatAmountParam, vachatMerchantTemplateFields, vachatSingleLine } from "@/modules/vachat/notice-fields";
import { readVachatTemplateCatalog } from "@/modules/vachat/templates";
import { otpTemplateDecision } from "@/lib/auth/otp/template-policy";
import { platformTemplateDecision } from "@/modules/vachat/platform-template-policy";
import { isScanTooOldToNotify } from "@/modules/whatsapp/scan-freshness";

export const VACHAT_DEFAULT_TEST_PHONE = "918618456029";
export const VACHAT_PLATFORM_WEBHOOK_EVENTS = ["message.status_updated", "message.received"] as const;

export type VachatNotifyIds = {
  orderId?: string | null;
  shipmentId?: string | null;
  eventCode?: string | null;
  occurredAt?: string | null;
};

export function vachatExternalRef(event: WatiNotifyEvent, ids: VachatNotifyIds) {
  const entity = ids.shipmentId ?? ids.orderId ?? "unknown";
  const scan = ids.eventCode && ids.occurredAt ? `:${ids.eventCode}:${ids.occurredAt}` : "";
  return `postbus:${event}:${entity}${scan}`;
}

function sameNotifyScan(
  left: { eventCode?: string | null; occurredAt?: string | null },
  right: { eventCode?: string | null; occurredAt?: string | null }
) {
  const leftScan = left.eventCode && left.occurredAt ? `${left.eventCode}|${left.occurredAt}` : null;
  const rightScan = right.eventCode && right.occurredAt ? `${right.eventCode}|${right.occurredAt}` : null;
  if (leftScan && rightScan) return leftScan === rightScan;
  return !leftScan && !rightScan;
}

export function vachatRecipientE164(raw?: string | null) {
  const trimmed = raw?.trim() || "";
  if (!trimmed) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a TEST WhatsApp number.");
  }
  try {
    return toIndiaWhatsappE164(trimmed);
  } catch {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a 10-digit Indian WhatsApp number.");
  }
}

async function isVachatEventAllowed(
  supabase: SupabaseClient,
  organizationId: string,
  event: WatiNotifyEvent,
  orgRow?: VachatConnectionRow | null
) {
  if (merchantVachatRowReady(orgRow)) {
    return isAutoWatiEventEnabled(supabase, organizationId, event);
  }
  const platform = await getPlatformVachatConfig();
  if (isPlatformVachatActive(platform)) {
    if (!platform.eventSettings[event]) return false;
    if (event === "shipment_delayed") return true;
    return isAutoWatiEventEnabled(supabase, organizationId, event);
  }
  return isAutoWatiEventEnabled(supabase, organizationId, event);
}

async function postVachatNotification(
  creds: { apiKey: string; apiBaseUrl: string },
  payload: Record<string, unknown>
) {
  const baseUrl = creds.apiBaseUrl.replace(/\/$/, "");
  const res = await fetch(`${baseUrl}/api/postbus/notifications`, {
    method: "POST",
    headers: vachatHeaders(creds.apiKey),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const json = (await res.json().catch(() => null)) as {
    data?: {
      message_id?: string;
      whatsapp_message_id?: string;
      duplicate?: boolean;
    };
    error?: { code?: string; message?: string };
  } | null;
  if (!res.ok) {
    const message =
      json?.error?.message || `Vachat notify failed (${res.status})`;
    const err = new Error(message) as Error & { status: number; code: string };
    err.status = res.status;
    err.code = json?.error?.code || `HTTP_${res.status}`;
    throw err;
  }
  return {
    sent: true as const,
    duplicate: Boolean(json?.data?.duplicate),
    messageId: json?.data?.message_id ?? null,
    whatsappMessageId: json?.data?.whatsapp_message_id ?? null,
  };
}

export type VachatSessionTextPayload = {
  to: string;
  text: string;
  extras?: { interactive_payload?: Record<string, unknown>; image_url?: string };
  orderId?: string;
};

export async function enqueueVachatSessionText(
  supabase: SupabaseClient,
  organizationId: string,
  payload: VachatSessionTextPayload
) {
  if (!organizationId || !payload.to.trim() || !payload.text.trim()) return { queued: false as const };
  const { createBackgroundJob } = await import("@/modules/jobs/service");
  await createBackgroundJob(supabase, {
    organizationId,
    jobType: "vachat-notify",
    entityType: "whatsapp_session",
    entityId: payload.orderId || crypto.randomUUID(),
    progress: {
      kind: "session_text",
      to: payload.to,
      text: payload.text.trim(),
      extras: payload.extras ?? null,
    },
  });
  return { queued: true as const };
}

export async function sendVachatSessionText(
  to: string,
  text: string,
  extras?: { interactive_payload?: Record<string, unknown>; image_url?: string }
) {
  const platform = await getPlatformVachatConfig();
  if (!isPlatformVachatActive(platform) || !text.trim()) return { sent: false as const };
  const recipient = vachatRecipientE164(to);
  const res = await fetch(`${platform.apiBaseUrl.replace(/\/$/, "")}/api/v1/messages`, {
    method: "POST",
    headers: vachatHeaders(platform.apiKey),
    body: JSON.stringify({
      to: recipient,
      text: text.trim(),
      content_text: text.trim(),
      ...(extras?.interactive_payload ? { interactive_payload: extras.interactive_payload } : {}),
      ...(extras?.image_url ? { image_url: extras.image_url, content_type: "image" } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    logError("vachat.session_text.failed", { status: res.status });
    return { sent: false as const };
  }
  return { sent: true as const };
}

async function loadOrgVachatRow(supabase: SupabaseClient, organizationId: string) {
  const { data } = await supabase
    .from("vachat_connections")
    .select("*")
    .eq("organization_id", organizationId)
    .maybeSingle();
  return (data as VachatConnectionRow | null) ?? null;
}

export async function sendVachatNotice(
  supabase: SupabaseClient,
  organizationId: string,
  event: WatiNotifyEvent,
  ids: VachatNotifyIds
) {
  const externalRef = vachatExternalRef(event, ids);
  // A job can wait in the queue, or for a wallet recharge, until its scan is old news.
  if (isScanTooOldToNotify(ids.occurredAt)) {
    await upsertVachatNotificationLog(supabase, {
      organizationId,
      orderId: ids.orderId,
      shipmentId: ids.shipmentId,
      event,
      externalRef,
      status: "skipped",
      error: "scan_too_old",
      walletHoldPayload: null,
    });
    return { skipped: true, reason: "scan_too_old" };
  }
  const { isOrgWatiConnected } = await import("@/modules/whatsapp/channel");
  if (await isOrgWatiConnected(supabase, organizationId)) {
    await upsertVachatNotificationLog(supabase, {
      organizationId,
      orderId: ids.orderId,
      shipmentId: ids.shipmentId,
      event,
      externalRef,
      status: "skipped",
      error: "wati_active",
    });
    return { skipped: true, reason: "wati_active" };
  }
  const connection = await loadOrgVachatRow(supabase, organizationId);
  if (!(await isVachatEventAllowed(supabase, organizationId, event, connection))) {
    await upsertVachatNotificationLog(supabase, {
      organizationId,
      orderId: ids.orderId,
      shipmentId: ids.shipmentId,
      event,
      externalRef,
      status: "skipped",
      error: "event_disabled",
    });
    return { skipped: true, reason: "event_disabled" };
  }
  const creds = await resolveVachatSendCredentials(organizationId, connection);
  if (!creds) {
    return { skipped: true };
  }

  const context = await loadNoticeContext(supabase, organizationId, ids);
  if (!context) {
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order or shipment not found for Vachat notify.");
  }

  const { data: org } = await supabase
    .from("organizations")
    .select("name")
    .eq("id", organizationId)
    .maybeSingle();

  const trackingNumber = context.trackingNumber ?? context.barcode;
  const trackingUrl = postbusTrackingLink(trackingNumber);
  const phone = context.phone?.trim();
  if (!phone) {
    await upsertVachatNotificationLog(supabase, {
      organizationId,
      orderId: ids.orderId,
      shipmentId: ids.shipmentId,
      event,
      externalRef,
      status: "failed",
      error: "missing_phone",
    });
    return { skipped: true, reason: "missing_phone" };
  }

  // Notices through the PostBus account are paid from the merchant's wallet.
  let walletBilled = false;
  if (creds.source === "platform") {
    const { holdWhatsappNotice, HELD_FOR_BALANCE_STATUS } = await import("@/modules/wallet/whatsapp-billing");
    const hold = await holdWhatsappNotice(organizationId, { externalRef, event, phone });
    if (!hold.proceed) {
      await upsertVachatNotificationLog(supabase, {
        organizationId,
        orderId: ids.orderId,
        shipmentId: ids.shipmentId,
        event,
        phone,
        externalRef,
        status: HELD_FOR_BALANCE_STATUS,
        error: hold.status === "WALLET_FROZEN" ? "wallet_on_hold" : "wallet_balance_low",
        walletHoldPayload: {
          event,
          shipmentId: ids.shipmentId ?? null,
          orderId: ids.orderId ?? null,
          eventCode: ids.eventCode ?? null,
          occurredAt: ids.occurredAt ?? null,
        },
      });
      return { skipped: true, reason: "wallet_balance_low" };
    }
    walletBilled = hold.billed;
  }

  try {
    const result = await postVachatNotification(creds, {
      merchant_id: organizationId,
      notification_type: event,
      external_ref: externalRef,
      to: phone.startsWith("+") ? phone : `+91${phone.replace(/\D/g, "").slice(-10)}`,
      customer_name: vachatSingleLine(context.customerName) || undefined,
      ...vachatMerchantTemplateFields(org?.name),
      order_number: vachatSingleLine(context.orderNumber) || undefined,
      amount: vachatAmountParam(context.amount) || undefined,
      delivery_address: vachatAddressParam(context.deliveryAddress) || undefined,
      tracking_number: vachatSingleLine(trackingNumber) || undefined,
      tracking_url: vachatSingleLine(trackingUrl, 500) || undefined,
      order_id: ids.orderId ?? context.orderNumber,
      shipment_id: ids.shipmentId,
    });
    await upsertVachatNotificationLog(supabase, {
      organizationId,
      orderId: ids.orderId,
      shipmentId: ids.shipmentId,
      event,
      phone,
      externalRef,
      status: "sent",
      vachatMessageId: result.messageId,
      whatsappMessageId: result.whatsappMessageId,
      ...(walletBilled ? { walletHoldPayload: null } : {}),
    });
    if (walletBilled) {
      const { settleWhatsappNotice } = await import("@/modules/wallet/whatsapp-billing");
      await settleWhatsappNotice(organizationId, {
        externalRef,
        outcome: "sent",
        providerMessageId: result.messageId,
        whatsappMessageId: result.whatsappMessageId,
      });
    }
    return result;
  } catch (error) {
    const anyError = error as { status?: number; code?: string; message?: string };
    await upsertVachatNotificationLog(supabase, {
      organizationId,
      orderId: ids.orderId,
      shipmentId: ids.shipmentId,
      event,
      phone,
      externalRef,
      status: "failed",
      error: anyError.message?.slice(0, 240) ?? "send_failed",
    });
    if (walletBilled) {
      // Not sent: give the money back now; a retry holds it again.
      const { settleWhatsappNotice } = await import("@/modules/wallet/whatsapp-billing");
      await settleWhatsappNotice(organizationId, { externalRef, outcome: "send_error" });
    }
    if (isPermanentVachatNotifyFailure(anyError.code, anyError.status)) {
      return { skipped: true, reason: anyError.code ?? "permanent_failure" };
    }
    throw error;
  }
}

export async function sendVachatTestNotice(
  supabase: SupabaseClient,
  organizationId: string,
  input?: { phone?: string | null; event?: string | null; shopName?: string | null }
) {
  const connection = await loadOrgVachatRow(supabase, organizationId);
  const creds = await resolveVachatSendCredentials(organizationId, connection);
  if (!creds) {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Connect VaChat before sending a test WhatsApp.");
  }
  const event =
    input?.event && (WATI_NOTIFY_EVENTS as readonly string[]).includes(input.event)
      ? (input.event as WatiNotifyEvent)
      : "booked";
  const to = vachatRecipientE164(input?.phone);
  const { data: org } = await supabase.from("organizations").select("name").eq("id", organizationId).maybeSingle();
  const trackingUrl = postbusTrackingLink("TESTTRACKIN");
  try {
    await postVachatNotification(creds, {
      merchant_id: organizationId,
      notification_type: event,
      external_ref: `postbus:test:${event}:${organizationId}:${Date.now()}`,
      to,
      customer_name: "Test customer",
      ...vachatMerchantTemplateFields(input?.shopName ?? org?.name ?? "PostBus"),
      order_number: "TEST-001",
      amount: "100",
      delivery_address: "Test address, Kochi, Kerala, 682001",
      tracking_number: "TESTTRACKIN",
      tracking_url: trackingUrl,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "VaChat test send failed.";
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, message);
  }
  return { sent: true, to, event };
}

export async function enqueueVachatNotify(
  supabase: SupabaseClient,
  organizationId: string,
  event: WatiNotifyEvent,
  ids: VachatNotifyIds
) {
  const { isOrgWatiConnected } = await import("@/modules/whatsapp/channel");
  if (await isOrgWatiConnected(supabase, organizationId)) return;
  const connection = await loadOrgVachatRow(supabase, organizationId);
  if (!(await isVachatEventAllowed(supabase, organizationId, event, connection))) return;
  const { canSendIndiaPostWhatsApp } = await import("@/modules/whatsapp/label-gate");
  if (!(await canSendIndiaPostWhatsApp(supabase, organizationId, event, ids.shipmentId))) return;
  const creds = await resolveVachatSendCredentials(organizationId, connection);
  if (!creds) return;
  const entityId = ids.shipmentId ?? ids.orderId;
  if (!entityId) return;
  if (!(WATI_NOTIFY_EVENTS as readonly string[]).includes(event)) return;
  if (await hasOpenVachatNotifyJob(supabase, organizationId, event, ids)) return;
  const { createBackgroundJob } = await import("@/modules/jobs/service");
  await createBackgroundJob(supabase, {
    organizationId,
    jobType: "vachat-notify",
    entityType: ids.shipmentId ? "shipment" : "order",
    entityId,
    progress: {
      event,
      shipmentId: ids.shipmentId ?? null,
      orderId: ids.orderId ?? null,
      eventCode: ids.eventCode ?? null,
      occurredAt: ids.occurredAt ?? null,
    },
  });
}

export function isDuplicateVachatNotifyJob(
  jobs: Array<{ entity_id?: string | null; progress?: unknown }>,
  event: WatiNotifyEvent,
  ids: VachatNotifyIds
) {
  return jobs.some((job) => {
    const progress = job.progress && typeof job.progress === "object" ? (job.progress as { event?: string }) : {};
    if (progress.event !== event) return false;
    const fromJob = vachatIdsFromJob(job.progress, job.entity_id);
    const sameOrder = Boolean(ids.orderId && (fromJob.orderId === ids.orderId || job.entity_id === ids.orderId));
    const sameShipment = Boolean(
      ids.shipmentId && (fromJob.shipmentId === ids.shipmentId || job.entity_id === ids.shipmentId)
    );
    if (!sameOrder && !sameShipment) return false;
    return sameNotifyScan(ids, fromJob);
  });
}

async function hasOpenVachatNotifyJob(
  supabase: SupabaseClient,
  organizationId: string,
  event: WatiNotifyEvent,
  ids: VachatNotifyIds
) {
  const entityIds = [ids.shipmentId, ids.orderId].filter((value): value is string => Boolean(value));
  if (!entityIds.length) return false;
  const { data } = await supabase
    .from("background_jobs")
    .select("entity_id, progress")
    .eq("organization_id", organizationId)
    .eq("job_type", "vachat-notify")
    .in("entity_id", entityIds)
    .in("status", ["QUEUED", "PENDING", "RUNNING", "RETRYING", "SUCCEEDED"]);
  return isDuplicateVachatNotifyJob(data ?? [], event, ids);
}

export function vachatEventFromJobProgress(progress: unknown): WatiNotifyEvent {
  const event =
    progress && typeof progress === "object" ? (progress as { event?: string }).event : undefined;
  if (event && (WATI_NOTIFY_EVENTS as readonly string[]).includes(event)) {
    return event as WatiNotifyEvent;
  }
  return "booked";
}

/**
 * Platform VaChat AUTHENTICATION template only.
 * OTP is a template parameter. Do not fall back to session text or merchant WATI.
 */
export async function sendVachatAuthenticationTemplate(input: {
  to: string;
  templateName: string;
  language: string;
  otp: string;
}) {
  const platform = await getPlatformVachatConfig();
  const templateName = input.templateName.trim();
  if (!isPlatformVachatActive(platform) || !templateName) {
    logError("vachat.auth_template.unavailable", {
      reason: isPlatformVachatActive(platform) ? "template_missing" : "platform_inactive",
    });
    throw new Error("vachat_auth_unavailable");
  }
  const catalog = await loadVachatTemplateCatalog(platform.apiBaseUrl, platform.apiKey);
  const decision = otpTemplateDecision(templateName, catalog);
  if (!decision.allow) {
    logError("vachat.auth_template.rejected", { reason: decision.reason });
    throw new Error(`vachat_auth_${decision.reason}`);
  }
  const recipient = vachatRecipientE164(input.to);
  const res = await fetch(`${platform.apiBaseUrl.replace(/\/$/, "")}/api/v1/messages`, {
    method: "POST",
    headers: vachatHeaders(platform.apiKey),
    body: JSON.stringify({
      to: recipient,
      type: "template",
      template: {
        name: templateName,
        language: input.language.trim() || "en",
        params: {
          body: [input.otp],
          buttonParams: { 0: input.otp },
        },
      },
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    logError("vachat.auth_template.failed", { status: res.status });
    throw new Error("vachat_auth_send_failed");
  }
  const json = (await res.json().catch(() => null)) as { data?: { message_id?: string } } | null;
  return { sent: true as const, messageId: json?.data?.message_id ?? null };
}

/**
 * Platform VaChat UTILITY/MARKETING template. Do not use AUTHENTICATION (OTP) templates.
 */
export async function sendVachatPlatformTemplate(input: {
  to: string;
  templateName: string;
  language?: string;
  bodyParams: string[];
}) {
  const platform = await getPlatformVachatConfig();
  const templateName = input.templateName.trim();
  if (!isPlatformVachatActive(platform) || !templateName) {
    logError("vachat.platform_template.unavailable", {
      reason: isPlatformVachatActive(platform) ? "template_missing" : "platform_inactive",
    });
    throw new Error("vachat_platform_unavailable");
  }
  const catalog = await loadVachatTemplateCatalog(platform.apiBaseUrl, platform.apiKey);
  const decision = platformTemplateDecision(templateName, catalog);
  if (!decision.allow) {
    logError("vachat.platform_template.rejected", { reason: decision.reason });
    throw new Error(`vachat_platform_${decision.reason}`);
  }
  const recipient = vachatRecipientE164(input.to);
  const language = (decision.language || input.language || "en").trim() || "en";
  const res = await fetch(`${platform.apiBaseUrl.replace(/\/$/, "")}/api/v1/messages`, {
    method: "POST",
    headers: vachatHeaders(platform.apiKey),
    body: JSON.stringify({
      to: recipient,
      type: "template",
      template: {
        name: templateName,
        language,
        params: { body: input.bodyParams },
      },
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    logError("vachat.platform_template.failed", { status: res.status });
    throw new Error("vachat_platform_send_failed");
  }
  const json = (await res.json().catch(() => null)) as { data?: { message_id?: string } } | null;
  return { sent: true as const, messageId: json?.data?.message_id ?? null };
}

async function loadVachatTemplateCatalog(apiBaseUrl: string, apiKey: string) {
  try {
    const res = await fetch(`${apiBaseUrl.replace(/\/$/, "")}/api/postbus/templates`, {
      headers: vachatHeaders(apiKey),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    return readVachatTemplateCatalog(await res.json().catch(() => null));
  } catch (error) {
    logError("vachat.auth_template.catalog_failed", {
      message: error instanceof Error ? error.message : "catalog",
    });
    return null;
  }
}

export function vachatIdsFromJob(progress: unknown, fallbackId?: string | null): VachatNotifyIds {
  const record = progress && typeof progress === "object" ? (progress as VachatNotifyIds) : {};
  return {
    shipmentId: record.shipmentId ?? (fallbackId && !record.orderId ? fallbackId : null),
    orderId: record.orderId ?? null,
    eventCode: record.eventCode ?? null,
    occurredAt: record.occurredAt ?? null,
  };
}
