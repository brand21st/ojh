import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { assertBrowserOrigin } from "@/lib/security/origin";
import { normalizeMultiUpDisposition } from "@/modules/labels/multi-up/request";
import {
  customLabelBarcodePng,
  loadCustomShippingLabel,
  previewFromPacking,
  printCustomShippingLabel,
  renderCustomShippingLabel,
  renderSampleCustomShippingLabel,
  type CustomLabelRequest,
} from "@/modules/labels/custom-label-service";
import { generateAndStoreOfficialIndiaPostLabelPdf } from "@/modules/labels/official-fetch";
import { persistPackingSlip } from "@/modules/labels/packing-fetch";
import { getLabelDashboardCounts } from "@/modules/labels/list";
import { retryIncompleteLabelById, retryIncompleteLabelsByIds } from "@/modules/labels/retry";
import { loadLabelPdfBytes } from "@/modules/labels/load";
import { pickOfficialPreviewLabel } from "@/modules/labels/preview-pick";
import { parseLabelTemplate } from "@/modules/labels/template-schema";
import {
  getLabelTemplateRow,
  saveLabelTemplate,
  saveMultiPrintDefaultQuantity,
} from "@/modules/labels/template-service";
import { organizationLogoUrl } from "@/modules/organizations/branding";
import { printMultiUpSheet, renderMultiUpSheet } from "@/modules/labels/multi-up/render";
import {
  claimManualPrintKey,
  printRequestFingerprint,
  releaseManualPrintKey,
  requirePrintIdempotencyKey,
  storeManualPrintKey,
} from "@/modules/print/manual-idempotency";
import { queuedPrintMessage } from "@/modules/print/queued-message";
import { enqueueManualPrintJob, getPrintStation, updatePrintSettings } from "@/modules/print/service";

export async function handleLabelTemplateRoutes(
  request: NextRequest,
  supabase: SupabaseClient,
  ctx: TenantContext,
  key: string,
  method: string,
  slugs: string[]
) {
  if (method === "GET" && slugs[0] === "labels" && slugs[1] === "summary" && !slugs[2]) {
    return getLabelDashboardCounts(supabase, ctx);
  }

  if (key === "GET label-template") {
    const row = await getLabelTemplateRow(supabase, ctx.organizationId);
    const { data: org } = await supabase
      .from("organizations")
      .select("logo_path")
      .eq("id", ctx.organizationId)
      .maybeSingle();
    return {
      template: row.template,
      multiPrintDefaultQuantity: row.multiPrintDefaultQuantity,
      logoUrl: organizationLogoUrl(org?.logo_path),
    };
  }

  if (key === "PUT label-template/multi-print-default") {
    assertBrowserOrigin(request, true);
    const body = (await request.json().catch(() => ({}))) as { quantity?: unknown };
    const multiPrintDefaultQuantity = await saveMultiPrintDefaultQuantity(
      supabase,
      ctx.organizationId,
      body.quantity as number
    );
    return { multiPrintDefaultQuantity };
  }

  if (key === "PUT label-template") {
    const body = (await request.json().catch(() => ({}))) as { template?: unknown };
    const template = parseLabelTemplate(body.template);
    const saved = await saveLabelTemplate(supabase, ctx.organizationId, template);
    await updatePrintSettings(supabase, ctx, { paperSize: saved.page.paperSize }).catch(() => null);
    return { template: saved };
  }

  if (key === "GET label-template/preview-data") {
    const official = await loadOfficialLabel(supabase, ctx.organizationId, null);
    return { sample: !official, shipmentId: official?.shipmentId ?? null };
  }

  if (key === "POST label-template/preview") {
    const official = await loadOfficialLabel(supabase, ctx.organizationId, null);
    if (!official) {
      throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Book a shipment to preview the India Post label.");
    }
    return new NextResponse(Buffer.from(official.bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'inline; filename="india-post-label.pdf"',
      },
    });
  }

  if (key === "GET label-template/barcode") {
    const barcode = await customLabelBarcodePng(supabase, ctx.organizationId, customLabelQuery(request));
    if (!barcode.png) {
      return { articleId: "", shipmentId: barcode.shipmentId };
    }
    return new NextResponse(new Uint8Array(barcode.png), {
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "private, no-store",
      },
    });
  }

  if (key === "GET label-template/custom-data") {
    const loaded = await loadCustomShippingLabel(supabase, ctx.organizationId, customLabelQuery(request));
    return { preview: previewFromPacking(loaded.data, loaded.shipmentId) };
  }

  if (key === "POST label-template/custom-preview" || key === "POST label-template/custom-download") {
    const body = await readCustomLabelBody(request);
    const hasTarget = Boolean(body.shipmentId?.trim() || body.orderId?.trim());
    const rendered = hasTarget
      ? await renderCustomShippingLabel(supabase, ctx.organizationId, body)
      : await renderSampleCustomShippingLabel(supabase, ctx.organizationId, body);
    const filename = `shipping-label-${rendered.shipmentId || "preview"}.pdf`;
    const disposition = key.endsWith("custom-download") ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(rendered.pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${disposition}; filename="${filename}"`,
      },
    });
  }

  if (key === "POST label-template/multi-sheet") {
    const body = await request.json().catch(() => ({}));
    const disposition = normalizeMultiUpDisposition(body);
    assertBrowserOrigin(request, disposition === "print");
    if (disposition === "print") {
      if (!ctx.permissions.includes("labels.write")) {
        throw new AppError(ERROR_CODES.FORBIDDEN, "You do not have permission to print labels.");
      }
      return printMultiUpSheet(supabase, ctx, body, {
        idempotencyKey: request.headers.get("idempotency-key"),
      });
    }
    const rendered = await renderMultiUpSheet(supabase, ctx.organizationId, body);
    const filename = "shipping-labels.pdf";
    const download = disposition === "attachment" ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(rendered.pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download}; filename="${filename}"`,
      },
    });
  }

  if (key === "POST label-template/custom-print") {
    assertBrowserOrigin(request, true);
    const body = await readCustomLabelBody(request);
    const rawKey = requirePrintIdempotencyKey(request.headers.get("idempotency-key"));
    const fingerprint = printRequestFingerprint({
      action: "custom-print",
      shipmentId: body.shipmentId ?? null,
      orderId: body.orderId ?? null,
      templateId: body.templateId ?? null,
    });
    const claimed = await claimManualPrintKey(supabase, ctx.organizationId, rawKey, fingerprint);
    if (claimed.cached) return claimed.cached;
    try {
      const printed = await printCustomShippingLabel(supabase, ctx, body, { idempotencyKey: claimed.key });
      const result = {
        labelId: printed.labelId,
        job: printed.job,
        connected: printed.connected,
        downloadPath: printed.downloadPath,
        message: printed.message,
      };
      await storeManualPrintKey(supabase, ctx.organizationId, claimed.key, result);
      return result;
    } catch (error) {
      await releaseManualPrintKey(supabase, ctx.organizationId, claimed.key);
      throw error;
    }
  }

  if (key === "POST label-template/print-test") {
    assertBrowserOrigin(request, true);
    const body = (await request.json().catch(() => ({}))) as { copies?: number };
    const official = await loadOfficialLabel(supabase, ctx.organizationId, null);
    if (!official) {
      throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Book a shipment to print the India Post label.");
    }
    const rawKey = requirePrintIdempotencyKey(request.headers.get("idempotency-key"));
    const fingerprint = printRequestFingerprint({ action: "print-test", labelId: official.id, copies: body.copies ?? 1 });
    const claimed = await claimManualPrintKey(supabase, ctx.organizationId, rawKey, fingerprint);
    if (claimed.cached) return claimed.cached;
    try {
      const job = await enqueueManualPrintJob(supabase, ctx, official.id, {
        paperSize: "A6",
        copies: body.copies,
        idempotencyKey: claimed.key,
      });
      const station = await getPrintStation(supabase, ctx.organizationId);
      const result = {
        job: { id: job.id, status: job.status, source: job.source, paperSize: "A6" },
        labelId: official.id,
        connected: station.connected,
        message: queuedPrintMessage({ connected: station.connected, delivery: job.delivery }),
        downloadPath: `/api/v1/labels/${official.id}/download?raw=1`,
      };
      await storeManualPrintKey(supabase, ctx.organizationId, claimed.key, result);
      return result;
    } catch (error) {
      await releaseManualPrintKey(supabase, ctx.organizationId, claimed.key);
      throw error;
    }
  }

  if (method === "POST" && slugs[0] === "labels" && slugs[1] === "retry-incomplete" && !slugs[2]) {
    const body = (await request.json().catch(() => ({}))) as { ids?: unknown };
    return retryIncompleteLabelsByIds(supabase, ctx.organizationId, body.ids);
  }

  if (method === "POST" && slugs[0] === "labels" && slugs[2] === "retry") {
    return retryIncompleteLabelById(supabase, ctx.organizationId, slugs[1]);
  }

  if (method === "POST" && slugs[0] === "labels" && slugs[2] === "packing-slip") {
    const { data: existing } = await supabase
      .from("labels")
      .select("id, shipment_id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", slugs[1])
      .maybeSingle();
    if (!existing?.shipment_id) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Label not found.");
    const packing = await persistPackingSlip(supabase, ctx.organizationId, String(existing.shipment_id));
    return {
      id: packing.id,
      kind: "MERCHANT",
      shipmentId: existing.shipment_id,
      downloadPath: `/api/v1/labels/${packing.id}/download`,
    };
  }

  if (method === "POST" && slugs[0] === "labels" && slugs[2] === "regenerate") {
    const body = (await request.json().catch(() => ({}))) as { confirm?: boolean };
    if (!body.confirm) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Confirm regenerate to create a new label file.");
    }
    const { data: existing } = await supabase
      .from("labels")
      .select("id, shipment_id, kind")
      .eq("organization_id", ctx.organizationId)
      .eq("id", slugs[1])
      .maybeSingle();
    if (!existing) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Label not found.");

    const created = await generateAndStoreOfficialIndiaPostLabelPdf(
      supabase,
      ctx.organizationId,
      String(existing.shipment_id)
    );
    if (!created.labelId) {
      throw new AppError(ERROR_CODES.LABEL_GENERATION_FAILED, "Could not save the India Post label.");
    }
    try {
      await persistPackingSlip(supabase, ctx.organizationId, created.shipmentId, { replace: true });
    } catch (error) {
      logError("PACKING_LABEL_FAILED", {
        organizationId: ctx.organizationId,
        shipmentId: created.shipmentId,
        message: error instanceof Error ? error.message : "unknown",
      });
      return {
        id: created.labelId,
        kind: "INDIA_POST",
        message:
          error instanceof Error
            ? `A new India Post label was generated. Packing slip skipped: ${error.message}`
            : "A new India Post label was generated. Packing slip skipped.",
      };
    }
    return {
      id: created.labelId,
      kind: "INDIA_POST",
      message: "A new India Post label and packing slip were generated.",
    };
  }

  return null;
}

function customLabelQuery(request: NextRequest): CustomLabelRequest {
  return {
    shipmentId: request.nextUrl.searchParams.get("shipmentId"),
    orderId: request.nextUrl.searchParams.get("orderId"),
    templateId: request.nextUrl.searchParams.get("templateId"),
    paymentPreview: paymentPreview(request.nextUrl.searchParams.get("paymentPreview")),
  };
}

async function readCustomLabelBody(request: NextRequest): Promise<CustomLabelRequest> {
  const body = (await request.json().catch(() => ({}))) as {
    shipmentId?: string;
    orderId?: string;
    templateId?: string;
    paymentPreview?: string;
    template?: unknown;
  };
  return {
    shipmentId: body.shipmentId,
    orderId: body.orderId,
    templateId: body.templateId,
    paymentPreview: paymentPreview(body.paymentPreview),
    template: body.template,
  };
}

function paymentPreview(value?: string | null): "COD" | "PREPAID" | null {
  const mode = (value ?? "").toUpperCase();
  if (mode === "COD" || mode === "PREPAID") return mode;
  return null;
}

async function loadOfficialLabel(
  supabase: SupabaseClient,
  organizationId: string,
  shipmentId: string | null
) {
  const { data } = await supabase
    .from("labels")
    .select("id, file_path, file_url, shipment_id, kind, status")
    .eq("organization_id", organizationId)
    .eq("status", "READY")
    .order("created_at", { ascending: false })
    .limit(80);
  const picked = pickOfficialPreviewLabel(data ?? [], shipmentId);
  if (!picked?.id || (!picked.file_path && !picked.file_url)) return null;
  try {
    const bytes = await loadLabelPdfBytes(supabase, organizationId, {
      id: picked.id,
      file_path: picked.file_path || "",
      file_url: picked.file_url,
      shipment_id: picked.shipment_id,
    });
    return { id: picked.id, shipmentId: picked.shipment_id ?? null, bytes };
  } catch {
    return null;
  }
}
