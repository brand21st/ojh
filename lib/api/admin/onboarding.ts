import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AdminContext } from "@/lib/api/admin-context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import {
  applyAdminAction,
  loadAdminOnboarding,
  parseAdminAction,
  WORKSPACE_STATUSES,
  workspacesCsv,
  writeOnboardingAudit,
} from "@/modules/onboarding/admin";
import { onboardingFlagOn } from "@/modules/onboarding/flag";
import { FOLLOWUP_RULE_KEYS, FOLLOWUP_RULE_LABELS, loadFollowupTemplates, saveFollowupTemplates } from "@/modules/onboarding/followups";
import { STEP_KEYS } from "@/modules/onboarding/steps";

const PAGE_SIZE = 25;

function notFound(): never {
  throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
}

function ip(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
}

const filterSchema = z.object({
  status: z.enum(WORKSPACE_STATUSES).optional(),
  step: z.enum(STEP_KEYS).optional(),
  q: z.string().trim().max(120).optional(),
  createdFrom: z.string().datetime({ offset: true }).optional().or(z.string().date().optional()),
  createdTo: z.string().datetime({ offset: true }).optional().or(z.string().date().optional()),
  page: z.coerce.number().int().min(1).max(1000).optional(),
});

function filters(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const raw = Object.fromEntries(
    ["status", "step", "q", "createdFrom", "createdTo", "page"].flatMap((key) => {
      const value = params.get(key);
      return value ? [[key, value]] : [];
    })
  );
  const parsed = filterSchema.safeParse(raw);
  if (!parsed.success) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid filters.");
  return parsed.data;
}

/**
 * Super Admin onboarding dashboard. 404 while ONBOARDING_V2_ENABLED is off. Every write action is
 * recorded in the workspace's audit_logs as onboarding.admin.<action>.
 */
export async function handleAdminOnboarding(
  request: NextRequest,
  supabase: SupabaseClient,
  ctx: AdminContext,
  slugs: string[],
  method: string
) {
  if (!onboardingFlagOn()) notFound();
  const [section, orgId, verb] = slugs;

  if (method === "GET" && slugs.length === 0) {
    const f = filters(request);
    const result = await loadAdminOnboarding(supabase, f, f.page ?? 1, PAGE_SIZE);
    return { ...result, all: undefined };
  }

  if (method === "GET" && section === "export" && slugs.length === 1) {
    const f = filters(request);
    const { all } = await loadAdminOnboarding(supabase, f, 1, PAGE_SIZE);
    const body = workspacesCsv(all, new Date());
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(body, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="postbus-onboarding-${date}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }

  if (section === "templates" && slugs.length === 1) {
    if (method === "GET") {
      return {
        rules: FOLLOWUP_RULE_KEYS.map((key) => ({ key, label: FOLLOWUP_RULE_LABELS[key] })),
        templates: await loadFollowupTemplates(supabase),
      };
    }
    if (method === "PUT") {
      const body = (await request.json()) as { templates?: unknown };
      const templates = await saveFollowupTemplates(supabase, body?.templates);
      return { rules: FOLLOWUP_RULE_KEYS.map((key) => ({ key, label: FOLLOWUP_RULE_LABELS[key] })), templates };
    }
  }

  if (method === "POST" && section === "workspaces" && verb === "actions" && slugs.length === 3) {
    if (!orgId || !z.string().uuid().safeParse(orgId).success) notFound();
    const action = parseAdminAction(await request.json());
    const result = await applyAdminAction(supabase, orgId, ctx.userId, action);
    await writeOnboardingAudit(supabase, { organizationId: orgId, actorId: ctx.userId, action, ip: ip(request), result });
    return { ok: true, result };
  }

  notFound();
}
