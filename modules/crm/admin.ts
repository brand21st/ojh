import type { NextRequest } from "next/server";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { AdminContext } from "@/lib/api/admin-context";
import type { createAdminClient } from "@/lib/supabase/admin";
import { loadCrmOnboardingAccount, loadCrmOnboardingBatch, loadCrmOnboardingSummary } from "@/modules/crm/onboarding";
import { listPageRange } from "@/lib/admin/account-list";
import {
  CRM_FOLLOWUP_VIEWS,
  CRM_PAGE_SIZE,
  CRM_SEGMENTS,
  CRM_SEGMENT_COLUMN,
  CRM_STAGES,
  autoFollowupsFor,
  isStaleAutoFollowup,
  STALE_AUTO_FOLLOWUP_OUTCOME,
  type CrmStaleCheck,
  createActivitySchema,
  createFollowupSchema,
  followupWindow,
  parseCrmAccountQuery,
  updateAccountSchema,
  updateFollowupSchema,
  addStaffSchema,
  reopenTrialSchema,
  type CrmAutoSource,
  type CrmFollowupView,
} from "@/modules/crm/schema";

type Db = ReturnType<typeof createAdminClient>;
// PostgREST builder generics differ between head-count and row selects; filters below are shared.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyQuery = any;

const ACCOUNT_COLUMNS =
  "organization_id, name, slug, account_status, created_at, owner_user_id, owner_name, owner_email, owner_whatsapp, owner_city, last_active_at, shipments_14d, shipments_30d, last_shipment_at, subscription_id, subscription_status, plan_name, billing_cycle, amount_paise, trial_end, current_period_end, owner_admin_id, pipeline_stage, priority, tags, last_contacted_at, next_followup_at, open_followups, is_new, is_active, is_paid, is_trial_ending, is_at_risk, is_payment_failed, is_churned, ever_paid, is_trial_expired, owner_india_post_contractual, current_period_start, expired_at, stage_is_manual, is_on_trial, has_booked";

const FOLLOWUP_COLUMNS =
  "id, organization_id, lead_user_id, team, kind, reason, title, details, priority, status, due_at, assigned_to, outcome, auto_key, created_by, completed_by, completed_at, created_at, updated_at, organizations(name, slug)";

const isUuid = (value: string | undefined) =>
  Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));

function checked<T>(result: { data: T; error: { message: string; code?: string } | null }, what: string): T {
  if (result.error) {
    if (result.error.code === "PGRST205" || result.error.code === "42P01") {
      throw new AppError(
        ERROR_CODES.PROFILE_UNAVAILABLE,
        "Sales & Support tables are missing. Apply migration 20261201120000_merchant_crm.sql."
      );
    }
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, `Could not ${what}.`);
  }
  return result.data;
}

export async function handleAdminCrm(
  request: NextRequest,
  supabase: Db,
  ctx: AdminContext,
  slugs: string[],
  method: string
) {
  const [section, id, sub] = slugs;
  const url = new URL(request.url);

  if (section === "overview" && method === "GET") return loadOverview(supabase, ctx);
  if (section === "team" && method === "GET") return { team: await loadTeam(supabase) };

  if (section === "accounts") {
    if (!id && method === "GET") return listAccounts(supabase, ctx, url.searchParams);
    if (isUuid(id) && !sub && method === "GET") return loadAccount(supabase, id!);
    if (isUuid(id) && !sub && method === "PATCH") return updateAccount(request, supabase, ctx, id!);
    if (isUuid(id) && sub === "reopen-trial" && method === "POST") return reopenTrial(request, supabase, ctx, id!);
    if (isUuid(id) && sub === "onboarding" && method === "GET") return loadCrmOnboardingAccount(supabase, id!);
  }

  // Setup progress for every merchant (independent of the ONBOARDING_V2 merchant-facing flag).
  if (section === "onboarding" && method === "GET") {
    if (id === "summary") return loadCrmOnboardingSummary(supabase);
    if (!id) return loadCrmOnboardingBatch(supabase, url.searchParams.get("ids"));
  }

  if (section === "leads" && isUuid(id) && method === "GET") return loadLead(supabase, id!);

  if (section === "followups") {
    if (!id && method === "GET") return listFollowups(supabase, ctx, url.searchParams);
    if (!id && method === "POST") return createFollowup(request, supabase, ctx);
    if (isUuid(id) && method === "PATCH") return updateFollowup(request, supabase, ctx, id!);
  }

  if (section === "activities" && !id && method === "POST") return createActivity(request, supabase, ctx);

  if (section === "auto-run" && method === "POST") return runAutoFollowups(supabase);

  if (section === "staff") {
    if (ctx.role && ctx.role !== "super") throw new AppError(ERROR_CODES.FORBIDDEN, "Super Admin access required.");
    if (!id && method === "GET") return { staff: await listStaff(supabase) };
    if (!id && method === "POST") return addStaff(request, supabase, ctx);
    if (isUuid(id) && method === "DELETE") return removeStaff(supabase, id!);
  }

  throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
}

async function loadTeam(supabase: Db) {
  const admins = checked(
    await supabase.from("platform_admins").select("user_id, email").not("user_id", "is", null).order("email"),
    "load the team"
  );
  // Staff table may not exist yet if its migration is unapplied; the team is then admins only.
  const { data: staffRows } = await supabase.from("admin_staff").select("user_id, email").order("email");
  const seen = new Set<string>();
  const rows = [...(admins ?? []), ...(staffRows ?? [])].filter((row) => {
    const id = row.user_id as string;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const ids = rows.map((row) => row.user_id as string);
  const { data: profiles } =
    ids.length > 0 ? await supabase.from("profiles").select("id, full_name").in("id", ids) : { data: [] };
  const names = new Map((profiles ?? []).map((row) => [row.id as string, (row.full_name as string | null) ?? null]));
  return rows.map((row) => ({
    userId: row.user_id as string,
    email: row.email as string,
    name: names.get(row.user_id as string) ?? null,
  }));
}

async function listStaff(supabase: Db) {
  const rows = checked(
    await supabase.from("admin_staff").select("user_id, email, role, created_at").order("created_at", { ascending: true }),
    "load staff"
  ) as Array<{ user_id: string; email: string; role: string; created_at: string }>;
  const ids = rows.map((row) => row.user_id);
  const { data: profiles } =
    ids.length > 0 ? await supabase.from("profiles").select("id, full_name, last_active_at").in("id", ids) : { data: [] };
  const byId = new Map((profiles ?? []).map((row) => [row.id as string, row]));
  return rows.map((row) => ({
    userId: row.user_id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    name: (byId.get(row.user_id)?.full_name as string | null | undefined) ?? null,
    lastActiveAt: (byId.get(row.user_id)?.last_active_at as string | null | undefined) ?? null,
  }));
}

async function addStaff(request: NextRequest, supabase: Db, ctx: AdminContext) {
  const body = addStaffSchema.parse(await request.json());
  const email = body.email;
  const { data: profile } = await supabase.from("profiles").select("id, email").ilike("email", email.replace(/[%_\\]/g, "\\$&")).maybeSingle();
  if (!profile) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "No confirmed PostBus account uses that email. Ask them to sign up and confirm their email first."
    );
  }
  const { data: admin } = await supabase.from("platform_admins").select("id").eq("user_id", profile.id).maybeSingle();
  if (admin) throw new AppError(ERROR_CODES.CONFLICT, "That person is already a Super Admin.");
  checked(
    await supabase
      .from("admin_staff")
      .upsert({ user_id: profile.id, email: email, role: "sales_marketing", created_by: ctx.userId }, { onConflict: "user_id" }),
    "add the staff member"
  );
  return { staff: await listStaff(supabase) };
}

async function removeStaff(supabase: Db, userId: string) {
  checked(await supabase.from("admin_staff").delete().eq("user_id", userId), "remove the staff member");
  return { staff: await listStaff(supabase) };
}

async function countWhere(supabase: Db, column: string | null, extra?: (q: AnyQuery) => AnyQuery) {
  let query: AnyQuery = supabase.from("admin_crm_accounts").select("organization_id", { count: "exact", head: true });
  if (column) query = query.eq(column, true);
  if (extra) query = extra(query);
  const { count, error } = await query;
  checked({ data: null, error }, "count accounts");
  return count ?? 0;
}

async function countFollowups(supabase: Db, view: CrmFollowupView, assignee?: string) {
  const window = followupWindow(view);
  let query = supabase.from("crm_followups").select("id", { count: "exact", head: true }).eq("status", window.status);
  if (window.before) query = query.lt("due_at", window.before);
  if (window.after) query = query.gte("due_at", window.after);
  if (assignee) query = query.eq("assigned_to", assignee);
  const { count, error } = await query;
  checked({ data: null, error }, "count follow-ups");
  return count ?? 0;
}

async function loadOverview(supabase: Db, ctx: AdminContext) {
  const segmentEntries = CRM_SEGMENTS.map((segment) => [
    segment,
    segment === "all" ? null : CRM_SEGMENT_COLUMN[segment],
  ]) as Array<[string, string | null]>;

  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [segmentCounts, stageCounts, signups7d, abandoned7d, overdue, today, upcoming, mine, unassigned, recent] =
    await Promise.all([
      Promise.all(segmentEntries.map(([, column]) => countWhere(supabase, column))),
      Promise.all(CRM_STAGES.map((stage) => countWhere(supabase, null, (q) => q.eq("pipeline_stage", stage)))),
      countWhere(supabase, null, (q) => q.gte("created_at", weekAgo)),
      supabase
        .from("admin_abandoned_signups")
        .select("id", { count: "exact", head: true })
        .gte("created_at", weekAgo)
        .then((r) => r.count ?? 0),
      countFollowups(supabase, "overdue"),
      countFollowups(supabase, "today"),
      countFollowups(supabase, "upcoming"),
      countFollowups(supabase, "due", ctx.userId),
      supabase
        .from("crm_followups")
        .select("id", { count: "exact", head: true })
        .eq("status", "open")
        .is("assigned_to", null)
        .then((r) => r.count ?? 0),
      supabase
        .from("crm_activities")
        .select("id, organization_id, lead_user_id, kind, body, created_by, created_at, organizations(name)")
        .order("created_at", { ascending: false })
        .limit(12),
    ]);

  const team = await loadTeam(supabase);
  return {
    segments: Object.fromEntries(segmentEntries.map(([segment], index) => [segment, segmentCounts[index]])),
    stages: Object.fromEntries(CRM_STAGES.map((stage, index) => [stage, stageCounts[index]])),
    signups7d,
    abandoned7d,
    followups: { overdue, today, upcoming, mine, unassigned },
    recentActivity: checked(recent, "load activity") ?? [],
    team,
  };
}

async function listAccounts(supabase: Db, ctx: AdminContext, search: URLSearchParams) {
  const params = parseCrmAccountQuery(search);
  const build = (head: boolean) => {
    let query: AnyQuery = head
      ? supabase.from("admin_crm_accounts").select("organization_id", { count: "exact", head: true })
      : supabase.from("admin_crm_accounts").select(ACCOUNT_COLUMNS);
    if (params.segment !== "all") query = query.eq(CRM_SEGMENT_COLUMN[params.segment], true);
    if (params.stage) query = query.eq("pipeline_stage", params.stage);
    if (params.owner === "me") query = query.eq("owner_admin_id", ctx.userId);
    else if (params.owner === "unassigned") query = query.is("owner_admin_id", null);
    else if (params.owner) query = query.eq("owner_admin_id", params.owner);
    if (params.q) {
      const pattern = `%${params.q}%`;
      query = query.or(
        `name.ilike."${pattern}",owner_email.ilike."${pattern}",owner_name.ilike."${pattern}",owner_whatsapp.ilike."${pattern}",slug.ilike."${pattern}"`
      );
    }
    return query;
  };
  const { count, error: countError } = await build(true);
  checked({ data: null, error: countError }, "count accounts");
  const range = listPageRange(params.page, CRM_PAGE_SIZE, count ?? 0);
  const sortExpired = params.sort === "expired" || (params.segment === "trial_expired" && !params.sort);
  const order = sortExpired
    ? { column: "expired_at", ascending: params.dir === "asc" }
    : params.segment === "new" || params.segment === "all"
      ? { column: "created_at", ascending: false }
      : params.segment === "trial_ending" || params.segment === "on_trial"
        ? { column: "trial_end", ascending: true }
        : { column: "last_shipment_at", ascending: false };
  const result = await build(false)
    .order(order.column, { ascending: order.ascending, nullsFirst: false })
    .range(range.from, range.to);
  const rows = checked(result as { data: unknown[]; error: null }, "list accounts");
  return { ...params, total: range.total, page: range.page, pageSize: CRM_PAGE_SIZE, items: rows ?? [] };
}

async function loadAccount(supabase: Db, organizationId: string) {
  const [account, followups, activities, members] = await Promise.all([
    supabase.from("admin_crm_accounts").select(ACCOUNT_COLUMNS).eq("organization_id", organizationId).maybeSingle(),
    supabase
      .from("crm_followups")
      .select(FOLLOWUP_COLUMNS)
      .eq("organization_id", organizationId)
      .order("status", { ascending: false })
      .order("due_at", { ascending: true })
      .limit(100),
    supabase
      .from("crm_activities")
      .select("id, kind, body, created_by, followup_id, created_at")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("organization_members")
      .select("user_id, role")
      .eq("organization_id", organizationId)
      .limit(50),
  ]);
  const row = checked(account, "load the account");
  if (!row) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Account not found.");
  const [{ data: profile }, { data: reopen }] = await Promise.all([
    supabase.from("crm_account_profiles").select("summary").eq("organization_id", organizationId).maybeSingle(),
    // Absent until the trial-reopen migration is applied; treat errors as "no reopen yet".
    supabase.from("crm_trial_reopens").select("days, granted_by, granted_at").eq("organization_id", organizationId).maybeSingle(),
  ]);
  return {
    account: { ...(row as Record<string, unknown>), summary: profile?.summary ?? null },
    trialReopen: reopen
      ? {
          days: Number(reopen.days),
          grantedBy: (reopen.granted_by as string | null) ?? null,
          grantedAt: reopen.granted_at as string,
        }
      : null,
    followups: checked(followups, "load follow-ups") ?? [],
    activities: checked(activities, "load activity") ?? [],
    members: await attachMemberProfiles(supabase, (checked(members, "load members") ?? []) as Array<{ user_id: string; role: string }>),
  };
}

const REOPEN_ERRORS: Array<[string, (typeof ERROR_CODES)[keyof typeof ERROR_CODES], string]> = [
  ["ALREADY_REOPENED", ERROR_CODES.CONFLICT, "This merchant already got their one free trial reopen."],
  ["NOT_EXPIRED_TRIAL", ERROR_CODES.VALIDATION_ERROR, "Only expired trials that never paid can be reopened."],
  ["NO_SUBSCRIPTION", ERROR_CODES.RESOURCE_NOT_FOUND, "This merchant has no subscription to reopen."],
  ["BAD_DAYS", ERROR_CODES.VALIDATION_ERROR, "A trial reopen must be 3 or 7 days."],
];

async function reopenTrial(request: NextRequest, supabase: Db, ctx: AdminContext, organizationId: string) {
  const body = reopenTrialSchema.parse(await request.json());
  const { data, error } = await supabase.rpc("crm_reopen_trial", {
    p_org: organizationId,
    p_days: body.days,
    p_actor: ctx.userId,
    p_role: ctx.role ?? "super",
  });
  if (error) {
    const known = REOPEN_ERRORS.find(([prefix]) => (error.message ?? "").includes(prefix));
    if (known) throw new AppError(known[1], known[2]);
    checked({ data: null, error }, "reopen the trial");
  }
  const trialEnd = String(data);
  const endLabel = new Date(trialEnd).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  checked(
    await supabase.from("crm_activities").insert({
      organization_id: organizationId,
      kind: "note",
      body: `Gave a ${body.days}-day trial (ends ${endLabel})`,
      created_by: ctx.userId,
    }),
    "log the trial reopen"
  );
  await touchContacted(supabase, organizationId, new Date().toISOString());
  return { trialEnd };
}

/** organization_members has no foreign key to profiles, so join them here instead of an embedded select. */
async function attachMemberProfiles(supabase: Db, members: Array<{ user_id: string; role: string }>) {
  const ids = members.map((member) => member.user_id);
  const { data: profiles } =
    ids.length > 0
      ? await supabase.from("profiles").select("id, full_name, email, whatsapp_number, last_active_at").in("id", ids)
      : { data: [] };
  const byId = new Map((profiles ?? []).map((row) => [row.id as string, row]));
  return members.map((member) => {
    const profile = byId.get(member.user_id);
    return {
      user_id: member.user_id,
      role: member.role,
      profiles: profile
        ? {
            full_name: (profile.full_name as string | null) ?? null,
            email: (profile.email as string | null) ?? null,
            whatsapp_number: (profile.whatsapp_number as string | null) ?? null,
            last_active_at: (profile.last_active_at as string | null) ?? null,
          }
        : null,
    };
  });
}

async function loadLead(supabase: Db, userId: string) {
  const [profile, abandoned, followups, activities] = await Promise.all([
    supabase.from("profiles").select("id, full_name, email, whatsapp_number, city, pincode, created_at, last_active_at").eq("id", userId).maybeSingle(),
    supabase.from("admin_abandoned_signups").select("id, full_name, email, whatsapp_number, city, pincode, created_at").eq("id", userId).maybeSingle(),
    supabase.from("crm_followups").select(FOLLOWUP_COLUMNS).eq("lead_user_id", userId).order("due_at", { ascending: true }).limit(100),
    supabase.from("crm_activities").select("id, kind, body, created_by, followup_id, created_at").eq("lead_user_id", userId).order("created_at", { ascending: false }).limit(200),
  ]);
  const lead = profile.data ?? abandoned.data;
  if (!lead) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Signup not found.");
  return {
    lead: { ...lead, emailConfirmed: Boolean(profile.data) },
    followups: checked(followups, "load follow-ups") ?? [],
    activities: checked(activities, "load activity") ?? [],
  };
}

async function updateAccount(request: NextRequest, supabase: Db, ctx: AdminContext, organizationId: string) {
  const body = updateAccountSchema.parse(await request.json());
  const { data: org } = await supabase.from("organizations").select("id").eq("id", organizationId).maybeSingle();
  if (!org) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Account not found.");
  const { data: before } = await supabase
    .from("crm_account_profiles")
    .select("pipeline_stage, owner_admin_id")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const { data: current } = await supabase
    .from("admin_crm_accounts")
    .select("pipeline_stage")
    .eq("organization_id", organizationId)
    .maybeSingle();

  const patch: Record<string, unknown> = { organization_id: organizationId, updated_at: new Date().toISOString() };
  if (body.pipelineStage !== undefined) patch.pipeline_stage = body.pipelineStage;
  if (body.priority !== undefined) patch.priority = body.priority;
  if (body.ownerAdminId !== undefined) patch.owner_admin_id = body.ownerAdminId;
  if (body.tags !== undefined) patch.tags = [...new Set(body.tags)];
  if (body.summary !== undefined) patch.summary = body.summary;
  checked(await supabase.from("crm_account_profiles").upsert(patch, { onConflict: "organization_id" }), "save the account");

  const activity: Array<Record<string, unknown>> = [];
  // Without a stored stage the account shows the automatic one; log changes against what the team saw.
  const prevManual = (before?.pipeline_stage as string | null | undefined) ?? null;
  const prevShown = prevManual ?? `${(current?.pipeline_stage as string | undefined) ?? "new"} (auto)`;
  if (body.pipelineStage && body.pipelineStage !== prevManual) {
    activity.push({ organization_id: organizationId, kind: "stage_change", body: `Stage ${prevShown} → ${body.pipelineStage}`, created_by: ctx.userId });
  } else if (body.pipelineStage === null && prevManual) {
    activity.push({ organization_id: organizationId, kind: "stage_change", body: `Stage ${prevManual} → automatic`, created_by: ctx.userId });
  }
  if (body.ownerAdminId !== undefined && body.ownerAdminId !== (before?.owner_admin_id ?? null)) {
    const team = await loadTeam(supabase);
    const who = team.find((member) => member.userId === body.ownerAdminId);
    activity.push({
      organization_id: organizationId,
      kind: "owner_change",
      body: body.ownerAdminId ? `Owner set to ${who?.name ?? who?.email ?? "team member"}` : "Owner removed",
      created_by: ctx.userId,
    });
  }
  if (activity.length) checked(await supabase.from("crm_activities").insert(activity), "log the change");
  return loadAccount(supabase, organizationId);
}

async function listFollowups(supabase: Db, ctx: AdminContext, search: URLSearchParams) {
  const rawView = search.get("view") ?? "due";
  const view = (CRM_FOLLOWUP_VIEWS as readonly string[]).includes(rawView) ? (rawView as CrmFollowupView) : "due";
  const assignee = search.get("assignee") ?? "";
  const team = search.get("team");
  const rawPage = Number(search.get("page") ?? 1);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const window = followupWindow(view);

  const build = (head: boolean) => {
    let query: AnyQuery = head
      ? supabase.from("crm_followups").select("id", { count: "exact", head: true })
      : supabase.from("crm_followups").select(FOLLOWUP_COLUMNS);
    query = query.eq("status", window.status);
    if (window.before) query = query.lt("due_at", window.before);
    if (window.after) query = query.gte("due_at", window.after);
    if (assignee === "me") query = query.eq("assigned_to", ctx.userId);
    else if (assignee === "unassigned") query = query.is("assigned_to", null);
    else if (isUuid(assignee)) query = query.eq("assigned_to", assignee);
    if (team === "sales" || team === "support") query = query.eq("team", team);
    return query;
  };
  const { count, error } = await build(true);
  checked({ data: null, error }, "count follow-ups");
  const range = listPageRange(page, CRM_PAGE_SIZE, count ?? 0);
  const rows = checked(
    await build(false)
      .order(view === "done" ? "completed_at" : "due_at", { ascending: view !== "done" })
      .range(range.from, range.to),
    "list follow-ups"
  ) as Array<Record<string, unknown>>;

  const leadIds = [...new Set(rows.map((row) => row.lead_user_id).filter(Boolean) as string[])];
  const leads = new Map<string, { name: string | null; email: string | null }>();
  if (leadIds.length) {
    const [{ data: profiles }, { data: abandoned }] = await Promise.all([
      supabase.from("profiles").select("id, full_name, email").in("id", leadIds),
      supabase.from("admin_abandoned_signups").select("id, full_name, email").in("id", leadIds),
    ]);
    for (const row of [...(abandoned ?? []), ...(profiles ?? [])]) {
      leads.set(row.id as string, { name: (row.full_name as string | null) ?? null, email: (row.email as string | null) ?? null });
    }
  }
  return {
    view,
    total: range.total,
    page: range.page,
    pageSize: CRM_PAGE_SIZE,
    items: rows.map((row) => ({ ...row, lead: row.lead_user_id ? leads.get(row.lead_user_id as string) ?? null : null })),
  };
}

async function createFollowup(request: NextRequest, supabase: Db, ctx: AdminContext) {
  const body = createFollowupSchema.parse(await request.json());
  const inserted = checked(
    await supabase
      .from("crm_followups")
      .insert({
        organization_id: body.organizationId ?? null,
        lead_user_id: body.organizationId ? null : body.leadUserId ?? null,
        team: body.team,
        kind: body.kind,
        reason: body.reason,
        title: body.title,
        details: body.details ?? null,
        priority: body.priority,
        due_at: body.dueAt,
        assigned_to: body.assignedTo ?? ctx.userId,
        created_by: ctx.userId,
      })
      .select(FOLLOWUP_COLUMNS)
      .single(),
    "create the follow-up"
  );
  return { followup: inserted };
}

async function updateFollowup(request: NextRequest, supabase: Db, ctx: AdminContext, id: string) {
  const body = updateFollowupSchema.parse(await request.json());
  const existing = checked(
    await supabase.from("crm_followups").select("id, organization_id, lead_user_id, status, title").eq("id", id).maybeSingle(),
    "load the follow-up"
  );
  if (!existing) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Follow-up not found.");

  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { updated_at: now };
  if (body.title !== undefined) patch.title = body.title;
  if (body.details !== undefined) patch.details = body.details;
  if (body.kind !== undefined) patch.kind = body.kind;
  if (body.team !== undefined) patch.team = body.team;
  if (body.priority !== undefined) patch.priority = body.priority;
  if (body.dueAt !== undefined) patch.due_at = body.dueAt;
  if (body.assignedTo !== undefined) patch.assigned_to = body.assignedTo;
  if (body.outcome !== undefined) patch.outcome = body.outcome;

  const closing = body.status && body.status !== "open" && existing.status === "open";
  if (body.status !== undefined) {
    patch.status = body.status;
    if (body.status === "open") {
      patch.completed_at = null;
      patch.completed_by = null;
    } else if (closing) {
      patch.completed_at = now;
      patch.completed_by = ctx.userId;
    }
  }
  const updated = checked(
    await supabase.from("crm_followups").update(patch).eq("id", id).select(FOLLOWUP_COLUMNS).single(),
    "update the follow-up"
  );

  if (closing) {
    const done = body.status === "done";
    const outcome = body.outcome?.trim();
    checked(
      await supabase.from("crm_activities").insert({
        organization_id: existing.organization_id,
        lead_user_id: existing.lead_user_id,
        followup_id: id,
        kind: done ? "followup_done" : "followup_cancelled",
        body: `${done ? "Done" : "Cancelled"}: ${existing.title}${outcome ? ` — ${outcome}` : ""}`.slice(0, 4000),
        created_by: ctx.userId,
      }),
      "log the follow-up"
    );
    if (done && existing.organization_id) await touchContacted(supabase, existing.organization_id, now);
  }
  return { followup: updated };
}

async function touchContacted(supabase: Db, organizationId: string, at: string) {
  await supabase
    .from("crm_account_profiles")
    .upsert({ organization_id: organizationId, last_contacted_at: at, updated_at: at }, { onConflict: "organization_id" });
}

async function createActivity(request: NextRequest, supabase: Db, ctx: AdminContext) {
  const body = createActivitySchema.parse(await request.json());
  const row = checked(
    await supabase
      .from("crm_activities")
      .insert({
        organization_id: body.organizationId ?? null,
        lead_user_id: body.organizationId ? null : body.leadUserId ?? null,
        kind: body.kind,
        body: body.body,
        created_by: ctx.userId,
      })
      .select("id, kind, body, created_by, followup_id, created_at")
      .single(),
    "save the note"
  );
  if (body.organizationId && body.kind !== "note") await touchContacted(supabase, body.organizationId, new Date().toISOString());
  return { activity: row };
}

const AUTO_SOURCE_COLUMNS =
  "organization_id, name, created_at, subscription_id, subscription_status, trial_end, current_period_end, is_new, is_paid, is_trial_ending, is_at_risk, is_payment_failed, owner_admin_id";

/** Creates missing automatic follow-ups. Safe to run repeatedly: auto_key dedupes. */
export async function runAutoFollowups(supabase: Db, now = new Date()) {
  const { data, error } = await supabase
    .from("admin_crm_accounts")
    .select(AUTO_SOURCE_COLUMNS)
    .or("is_new.eq.true,is_trial_ending.eq.true,is_at_risk.eq.true,is_payment_failed.eq.true")
    .eq("account_status", "ACTIVE")
    .limit(2000);
  checked({ data: null, error }, "load accounts for follow-ups");
  const rows = ((data ?? []) as unknown as CrmAutoSource[]).flatMap((row) => autoFollowupsFor(row, now));
  let created = 0;
  for (let index = 0; index < rows.length; index += 200) {
    const chunk = rows.slice(index, index + 200);
    const result = await supabase
      .from("crm_followups")
      .upsert(chunk, { onConflict: "auto_key", ignoreDuplicates: true })
      .select("id");
    checked({ data: null, error: result.error }, "create follow-ups");
    created += result.data?.length ?? 0;
  }
  const closed = await closeStaleAutoFollowups(supabase, now);
  return { candidates: rows.length, created, closed };
}

const chunks = <T,>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size));

/**
 * Cancels open automatic welcome / trial-ending follow-ups whose account has moved on (trial over, or paid),
 * so the queue only holds calls worth making. Manual follow-ups are left alone.
 */
export async function closeStaleAutoFollowups(supabase: Db, now = new Date()) {
  const { data: open, error } = await supabase
    .from("crm_followups")
    .select("id, organization_id, reason")
    .eq("status", "open")
    .not("auto_key", "is", null)
    .in("reason", ["new_signup", "trial_ending"])
    .not("organization_id", "is", null)
    .limit(2000);
  checked({ data: null, error }, "load open follow-ups");
  const rows = (open ?? []) as Array<{ id: string; organization_id: string; reason: string }>;
  if (rows.length === 0) return 0;

  const flags = new Map<string, CrmStaleCheck>();
  for (const ids of chunks([...new Set(rows.map((row) => row.organization_id))], 100)) {
    const result = await supabase
      .from("admin_crm_accounts")
      .select("organization_id, is_paid, is_trial_expired, is_churned")
      .in("organization_id", ids);
    checked({ data: null, error: result.error }, "load accounts for follow-ups");
    for (const row of (result.data ?? []) as Array<CrmStaleCheck & { organization_id: string }>) flags.set(row.organization_id, row);
  }

  const stale = rows.filter((row) => isStaleAutoFollowup(row.reason, flags.get(row.organization_id))).map((row) => row.id);
  const at = now.toISOString();
  let closed = 0;
  for (const ids of chunks(stale, 100)) {
    const result = await supabase
      .from("crm_followups")
      .update({ status: "cancelled", outcome: STALE_AUTO_FOLLOWUP_OUTCOME, completed_at: at, completed_by: null, updated_at: at })
      .in("id", ids)
      .eq("status", "open")
      .select("id");
    checked({ data: null, error: result.error }, "close stale follow-ups");
    closed += result.data?.length ?? 0;
  }
  return closed;
}
