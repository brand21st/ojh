# Smart Customer Onboarding & Activation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring new PostBus workspaces from signup to their first booked India Post shipment with a guided, data-driven checklist. Super Admin gets visibility into each workspace's progress and can act on it.

**Architecture:** A pure step engine (`modules/onboarding/steps.ts`) works out each step's status from facts loaded server-side out of existing tables (India Post connection, contracts, barcode ranges, pickup locations, Shopify, shipments, labels, invites). Only manual overrides (Skipped, Needs Assistance) and welcome answers are stored, in new `onboarding_*` tables. Everything sits behind `ONBOARDING_V2_ENABLED` plus an org allowlist. Tenant routes go through `lib/api/v1/dispatch.ts` and admin routes through `lib/api/admin/handle.ts`. Follow-ups go through the existing platform VaChat sender and `vachat_notification_logs`.

**Tech Stack:** Next.js 16.4.6 (App Router, React Compiler), Supabase (RLS + service role), TanStack Query, driver.js (already installed), vitest, PostHog server SDK, VaChat.

**Spec:** The user's pasted "Smart Customer Onboarding & Activation System" spec. This session only received a section summary, not the verbatim text. Where the spec pins exact copy, thresholds or schedules that are not reproduced here, the defaults below apply until the user corrects them.

## Global Constraints

- `.env.local` = PRODUCTION. No data mutation, migration, or sign-in from :3000. Migrations are written, not applied, until the user says yes (prod project `hgacoeoovjxkzfbesmvl`).
- Every new surface is off unless `ONBOARDING_V2_ENABLED=true` **and** the org is in `ONBOARDING_V2_ORG_ALLOWLIST`, which takes comma-separated org ids, or `*` for all. When a workspace isn't enabled, all `/api/v1/onboarding/*` routes return 404 and the UI renders nothing new.
- Step statuses are exactly `not_started | in_progress | completed | skipped | blocked | needs_assistance`.
- Tutorial languages are exactly `en | ml | hi | ta`. Fallback order is requested → `en` → any published language → no player (a text card, never a broken embed).
- Tours never click or submit real booking controls. Demo mode never writes shipments, AWBs/barcodes, usage counters, notifications, or analytics.
- Analytics properties come from a fixed allowlist: no names, emails, phones, addresses, credentials, or free text.
- The support card and the support summary never contain passwords, tokens, encrypted columns, full contract IDs (masked to the last 4 characters), or phone numbers.
- Admin write actions each insert one `audit_logs` row with `action` prefixed `onboarding.admin.`.
- No deploys. No commits unless the user asks. Typecheck through a temp `tmp/tsconfig.onboarding-check.json`, deleted afterwards. Tests run with `npx vitest run --exclude "**/*.pg.test.ts" <paths>`.

## Where the real architecture differs from the spec

| Spec | Reality → decision |
|---|---|
| `/onboarding` Getting Started dashboard | `/onboarding` is the **create-workspace** page (no org yet). Decision: `/onboarding` keeps creating the workspace when there is no org. With an org and the flag on, it renders Getting Started. The welcome wizard lives at `/onboarding/welcome`. |
| "Super Admin" area | Real route is `/admin` (`app/(site)/(admin)/admin`), gated by `platform_admins` / `PLATFORM_ADMIN_EMAIL`. New page: `/admin/onboarding`. |
| Tutorial system | Already exists: `tutorials` + `tutorial_categories` (YouTube, draft/published), `/dashboard/tutorials`, `/admin/tutorials`, `modules/tutorials`. Decision: extend it with a `tutorial_localizations` table and a `step_key` link. No new tutorial system. |
| Product tours | driver.js is already wired (`lib/dashboard/product-tour.ts`, `components/dashboard/product-tour.tsx`, `data-tour` attributes). Decision: turn it into a tour registry. |
| India Post first-run popup | `IndiaPostOnboardingDialog` + banner exist and key off `profiles.india_post_onboarding_dismissed_at`. Decision: when v2 is enabled for the org, the welcome wizard replaces this dialog, so the user never sees two popups. The banner stays. |
| Customer ID / Contract ID | They live on `india_post_connections.bulk_customer_id` / `contract_id`, plus per-service rows in `india_post_contracts`. |
| AWB/barcode series | `barcode_ranges` (prefix, start/end/next). |
| Sender/pickup address | `pickup_locations` (default row), or the address columns on `organizations` (`line1/city/state/pincode/phone`). |
| Demo mode | There is no sandbox tenant. Decision: demo mode is **client-only fixtures** at `/onboarding/demo` with a simulated booking. It makes zero API writes, so isolation comes from the design rather than from filtering. |
| Audit log | `audit_logs` is org-scoped (`organization_id not null`). That fits admin actions on a workspace. `billing_audit_logs` is left alone. |
| Analytics | PostHog client (`lib/analytics/posthog.ts`) and server (`posthog-server.ts`, errors only). Decision: a DB-first `onboarding_events` table with a unique `dedupe_key` provides idempotency, then a best-effort server PostHog capture. |
| WhatsApp follow-ups | `modules/vachat/abandoned-signup.ts` is the model: platform config, `sendVachatPlatformTemplate`, and `vachat_notification_logs` with an `external_ref` for dedupe. Follow-up timing comes from a new cron route, because the job runner is DB-driven through `/api/cron/*`. |

## Default step catalogue

The keys are stable. The order is the display order.

| key | completed when | in_progress when | blocked when |
|---|---|---|---|
| `business_profile` | welcome business answers saved **and** `organizations.phone` set | either one | — |
| `india_post_credentials` | `india_post_connections.status = CONNECTED` | encrypted username+password present, status PENDING/NOT_CONNECTED | status ERROR/DISCONNECTED (reason code `connection_error`) |
| `contract_ids` | `bulk_customer_id` and (`contract_id` or ≥1 active `india_post_contracts`) | one of them | — |
| `awb_series` | an active `barcode_ranges` row with `next_number <= end_number` | — | every active range exhausted (`awb_exhausted`) |
| `sender_address` | default `pickup_locations` row, or org `line1+city+state+pincode` | some org address fields set | — |
| `shopify` | `shopify_connections.status = CONNECTED` | a row exists with any other status | status ERROR |
| `first_booking` | any `shipments.status` in BOOKED…DELIVERED, RTO | a shipment exists in QUEUED/BOOKING | — |
| `first_label` | any `labels.status = READY` | a label PENDING | — |
| `team_invite` | an `organization_invites` row, or >1 `organization_members` | — | — |

Rules: auto evidence of `completed` always wins over a stored override. Otherwise a stored `skipped` / `needs_assistance` wins over the computed status. `shopify` defaults to `skipped` when the welcome answer `salesChannel` is not `shopify`. The required core for "activated" is `india_post_credentials, contract_ids, awb_series, sender_address, first_booking`.

**Existing customers:** `shouldShowWelcome` is false when the welcome is already completed or dismissed, **or** when the four setup core steps (credentials, contracts, awb, sender) are all completed, **or** when `first_booking` is completed.

## Review Focus

1. **A workspace that was fully configured before the rollout** must never see the welcome popup or WhatsApp nudges. This is pinned in Task 2 (`shouldShowWelcome`) and Task 9 (`dueFollowups` skips activated orgs).
2. **A non-owner member (OPERATOR/PACKER/VIEWER)** must see the checklist read-only. PATCH routes must return 403 for them. Pinned in Task 3 (v1-permissions test).
3. **The India Post connection errors after it had been connected.** The step flips to `blocked` with a reason, and the support card shows the error **code**, never the raw `last_error` text, which may echo credentials. Pinned in Tasks 2 and 7.
4. **A tutorial with only a Malayalam version, requested in Tamil.** The player falls back to the Malayalam version instead of an empty iframe. A tutorial with no published localization and an invalid legacy URL renders the text card. Pinned in Task 5.
5. **The cron runs twice in the same minute, or after a crash.** Each follow-up is sent at most once (unique `dedupe_key`), and nothing is sent outside 09:00–20:00 IST or after an opt-out. Pinned in Task 9.

---

## File Structure

```
supabase/migrations/20261205100000_onboarding_activation.sql   tables, RLS, grants, tutorial_localizations
modules/onboarding/flag.ts            onboardingEnabledFor(orgId)
modules/onboarding/steps.ts           STEP_KEYS, types, evaluateSteps(), isActivated(), shouldShowWelcome()
modules/onboarding/facts.ts           loadOnboardingFacts(admin, orgId) → OnboardingFacts
modules/onboarding/service.ts         getOnboardingState, saveWelcome, setStepOverride, setDemoMode
modules/onboarding/events.ts          ONBOARDING_EVENTS, sanitizeEventProps, recordOnboardingEvent
modules/onboarding/support-summary.ts buildSupportSummary(state, facts) (redacted)
modules/onboarding/followups.ts       FOLLOWUP_RULES, dueFollowups(), runOnboardingFollowups()
modules/onboarding/admin.ts           listOnboardingWorkspaces, onboardingMetrics, funnel, adminAction
modules/onboarding/demo-fixtures.ts   static demo orders + simulated booking reducer
modules/tutorials/localization.ts     pickLocalization(), TUTORIAL_LANGUAGES
lib/api/v1/onboarding.ts              tenant routes
lib/api/admin/onboarding.ts           admin routes
app/api/cron/onboarding/route.ts      follow-up sweep
app/(site)/onboarding/page.tsx        (modify) branch: create workspace | Getting Started
app/(site)/onboarding/welcome/page.tsx
app/(site)/onboarding/demo/page.tsx
app/(site)/(admin)/admin/onboarding/page.tsx
components/onboarding/*               welcome-wizard, checklist-card, step-row, getting-started, support-card, tutorial-slot, demo-sandbox
lib/dashboard/tours.ts                (rename/extend product-tour.ts) tour registry
```

---

### Task 1: Migration + flag

**Files:**
- Create: `supabase/migrations/20261205100000_onboarding_activation.sql`, `modules/onboarding/flag.ts`, `modules/onboarding/flag.test.ts`

**Interfaces:**
- Produces: `onboardingEnabledFor(orgId: string | null | undefined): boolean`. Tables: `organization_onboarding(organization_id pk, welcome_answers jsonb, welcome_completed_at, welcome_dismissed_at, preferred_language text check in (en,ml,hi,ta) default 'en', demo_mode boolean default false, whatsapp_opt_out_at, followups_paused_at, activated_at, created_at, updated_at)`, `organization_onboarding_steps(organization_id, step_key, status check (6 values), source check ('user','admin'), note text ≤500, updated_by uuid, updated_at, pk(organization_id, step_key))`, `onboarding_events(id, organization_id, event text, dedupe_key text unique, properties jsonb, created_at)`, `onboarding_followups(id, organization_id, rule_key, dedupe_key text unique, status check ('queued','sent','skipped','failed'), reason text, vachat_log_external_ref text, created_at)`, `tutorial_localizations(id, tutorial_id fk cascade, language check (en,ml,hi,ta), title, description, youtube_url, status check (draft,published), unique(tutorial_id, language))`, `tutorials.step_key text null`.

- [ ] **Step 1: Write the failing test.** `flag.test.ts`: off when `ONBOARDING_V2_ENABLED` is unset. Off when it is enabled but the allowlist is empty. On for a listed id. On for every org with `*`. Off for a null orgId.
- [ ] **Step 2: Run** `npx vitest run modules/onboarding/flag.test.ts`. Expect a FAIL (module missing).
- [ ] **Step 3: Implement the flag** by reading `process.env` on each call, the same way as `modules/sidekick/flag.ts`. Write the migration with `if not exists` guards and RLS enabled. Members get `select` on their own org's rows through `is_org_member(organization_id)` (verify the helper name in `20260919090000_init_enums_identity.sql`). Platform admins get `select` through `is_platform_admin()`. All writes go through the service role. `revoke` from anon. `tutorial_localizations` read policy: `status='published' and auth.uid() is not null`, or platform admin.
- [ ] **Step 4: Run** the test and expect a PASS. Do not apply the migration.

### Task 2: Step engine (pure)

**Files:** Create `modules/onboarding/steps.ts`, `modules/onboarding/steps.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const STEP_KEYS = ["business_profile","india_post_credentials","contract_ids","awb_series","sender_address","shopify","first_booking","first_label","team_invite"] as const;
  export type StepKey = typeof STEP_KEYS[number];
  export type StepStatus = "not_started"|"in_progress"|"completed"|"skipped"|"blocked"|"needs_assistance";
  export type OnboardingFacts = { welcomeAnswers: WelcomeAnswers|null; orgPhone: boolean; orgAddressFields: number /*0-4*/; hasDefaultPickup: boolean;
    indiaPost: { status: string|null; hasCredentials: boolean; hasCustomerId: boolean; hasContractId: boolean; activeContracts: number };
    barcode: { activeRanges: number; usableRanges: number }; shopify: { status: string|null };
    shipments: { booked: number; inFlight: number }; labels: { ready: number; pending: number }; team: { invites: number; members: number } };
  export type StepOverride = { status: "skipped"|"needs_assistance"; note?: string|null };
  export type EvaluatedStep = { key: StepKey; status: StepStatus; source: "auto"|"user"|"admin"; reason?: string };
  export function evaluateSteps(facts: OnboardingFacts, overrides: Partial<Record<StepKey, StepOverride & {source:"user"|"admin"}>>): EvaluatedStep[];
  export function isActivated(steps: EvaluatedStep[]): boolean;
  export function progressPercent(steps: EvaluatedStep[]): number; // completed+skipped / total, rounded
  export function shouldShowWelcome(input: { enabled: boolean; welcomeCompletedAt: string|null; welcomeDismissedAt: string|null; steps: EvaluatedStep[] }): boolean;
  export type WelcomeAnswers = { hasIndiaPostContract: "yes"|"no"|"unsure"; hasApiCredentials: "yes"|"no"|"unsure";
    businessType: "d2c_brand"|"reseller"|"marketplace_seller"|"offline_store"|"other"; monthlyVolume: "lt_100"|"100_500"|"500_2000"|"gt_2000";
    salesChannel: "shopify"|"woocommerce"|"website_other"|"whatsapp_instagram"|"offline"; preferredLanguage: "en"|"ml"|"hi"|"ta" };
  ```
- [ ] **Step 1: Write the failing tests.** Each rule in the step catalogue table gets one case. Also cover these:
  - A stored `skipped` on `first_booking` loses to `facts.shipments.booked=1`, giving `completed`.
  - With `salesChannel:"offline"` and no override, `shopify` is `skipped`.
  - India Post status `ERROR` gives `blocked` with reason `"connection_error"`.
  - All ranges exhausted gives `blocked` with reason `"awb_exhausted"`.
  - **Review Focus 1:** a fully configured pre-rollout org with `welcomeCompletedAt=null` gets `shouldShowWelcome === false`.
  - `isActivated` is true only when all five core steps are completed.
- [ ] **Step 2: Run** them and expect a FAIL.
- [ ] **Step 3: Implement** the functions as pure code with no I/O.
- [ ] **Step 4: Run** them and expect a PASS.

### Task 3: Facts loader, service, events, tenant API, permissions

**Files:** Create `modules/onboarding/facts.ts`, `service.ts`, `events.ts`, `events.test.ts`, `service.test.ts`, `lib/api/v1/onboarding.ts`. Modify `lib/api/v1/dispatch.ts`, `lib/api/v1-permissions.ts`, `lib/api/v1-permissions.test.ts`, `types/api.ts`.

**Interfaces:**
- Consumes: Task 2 types. `createAdminClient`. `TenantContext` (`ctx.organizationId`, `ctx.userId`, `ctx.role`).
- Produces:
  - `loadOnboardingFacts(admin, orgId): Promise<OnboardingFacts>`. Uses `head:true` count queries and selects only boolean-derivable columns, never encrypted values; it does `select("encrypted_username, encrypted_password")` and maps to `Boolean(...)` before returning.
  - `getOnboardingState(admin, orgId): Promise<OnboardingState>`, where `OnboardingState = { enabled: true; steps: EvaluatedStep[]; progress: number; activated: boolean; showWelcome: boolean; welcomeAnswers: WelcomeAnswers|null; preferredLanguage; demoMode: boolean; whatsappOptOut: boolean }`. It also sets `activated_at` the first time activation is reached and records `onboarding_activated`.
  - `saveWelcome(admin, ctx, answers | {dismissed:true})`, `setStepOverride(admin, ctx, key, override|null, source)`, `setDemoMode(admin, ctx, on)`, `setWhatsappOptOut(admin, ctx, optOut)`.
  - `ONBOARDING_EVENTS = ["onboarding_welcome_viewed","onboarding_welcome_completed","onboarding_welcome_dismissed","onboarding_step_completed","onboarding_step_skipped","onboarding_help_requested","onboarding_tutorial_played","onboarding_tour_started","onboarding_tour_completed","onboarding_demo_started","onboarding_activated"] as const`.
  - `sanitizeEventProps(props): Record<string,string|number|boolean>`. Allowed keys: `step_key, status, language, tour_id, tutorial_id, source, business_type, monthly_volume, sales_channel, progress`. Everything else is dropped. Strings over 64 chars are dropped.
  - `recordOnboardingEvent(admin, orgId, event, dedupeKey, props)`. Inserts with `onConflict: "dedupe_key", ignoreDuplicates: true`. PostHog capture happens only when a row was inserted, with `distinctId = "org:" + orgId`.
  - Routes, all 404 when the flag is off:

    | Method | Path | Permission |
    |---|---|---|
    | GET | `onboarding` | `orders.read` |
    | POST | `onboarding/welcome` | `settings.manage` |
    | PATCH | `onboarding/steps/:key` with `{status:"skipped"\|"needs_assistance"\|null, note?}` | `settings.manage` |
    | PATCH | `onboarding/preferences` with `{demoMode?, whatsappOptOut?, preferredLanguage?}` | `settings.manage` |
    | POST | `onboarding/events` with `{event, dedupeKey?, props}` for client events (tour/tutorial) | `orders.read` |
    | GET | `onboarding/support-summary` | `orders.read` (Task 7) |

    Client events are rate-limited at 30/min/user. The server-side dedupe key is `${orgId}:${event}:${props.step_key??props.tour_id??props.tutorial_id??""}`.
- [ ] **Step 1: Write the failing tests.**
  - `events.test.ts`: sanitize drops `email`, `phone`, `name` and an unknown key. Recording twice with the same dedupe key calls PostHog once, using a fake admin client whose upsert returns `[]` on the second call.
  - `v1-permissions.test.ts`: `PATCH onboarding/steps/x` maps to `settings.manage`, and `GET onboarding` maps to `orders.read`. This covers **Review Focus 2**: VIEWER/PACKER lack `settings.manage`, so assert it with `hasPermission` from `lib/permissions/rbac`.
  - `service.test.ts`: `setStepOverride` rejects an unknown key (VALIDATION_ERROR) and rejects `status:"completed"`, since completed can only come from evidence.
- [ ] **Step 2: Run** them and expect a FAIL.
- [ ] **Step 3: Implement** and register `handleOnboardingRoutes` in dispatch, the same way as `handleSidekickRoutes`.
- [ ] **Step 4: Run** them and expect a PASS. Then run the dispatch and permissions suites.

### Task 4: Welcome wizard, Getting Started, dashboard checklist

**Files:** Create `lib/hooks/use-onboarding.ts`, `components/onboarding/welcome-wizard.tsx`, `checklist-card.tsx`, `step-row.tsx`, `getting-started.tsx`, `step-meta.ts`, `app/(site)/onboarding/welcome/page.tsx`. Modify `app/(site)/onboarding/page.tsx`, `app/(site)/dashboard/page.tsx` (mount the card), `components/dashboard/india-post-onboarding-host.tsx` (suppress the dialog when `state.enabled`).

**Interfaces:**
- Consumes: Task 3 routes. `useOnboarding()` returns `{ state: OnboardingState|null (null on 404), ... mutations }`. The query key is `["onboarding"]`, with `retry:false` on 404.
- Produces: `STEP_META: Record<StepKey,{ title; description; href; tourId?; tutorialStepKey }>`. Hrefs: credentials/contract/awb → `/dashboard/integrations/india-post#india-post-connection`; sender → `/dashboard/settings` (verify the anchor); shopify → `/dashboard/integrations/shopify`; first_booking → `/dashboard/orders`; first_label → `/dashboard/labels`; team → `/dashboard/team`.
- Wizard flow: (1) welcome, (2) qualification (contract? API credentials?), (3) business questions, (4) personalised plan. With no contract, it shows "How to get an India Post contract" plus a needs-assistance CTA. With a contract but no credentials, it points to the India Post connect step. Then it saves `WelcomeAnswers`. The "Skip for now" button calls `{dismissed:true}`. Only roles with `settings.manage` see the wizard. Others see the checklist read-only, with the step buttons hidden.
- The checklist card is collapsible and dismissible per user (localStorage key `postbus.onboarding.checklist.v1:<userId>`). It hides itself once `activated`. Each row links out and offers Skip / Need help.
- [ ] **Step 1: Write the failing test.** `components/onboarding/step-meta.test.ts`: every `StepKey` has meta, and every href starts with `/dashboard`.
- [ ] **Step 2: Run** it, expect a FAIL, implement, then run again and expect a PASS.
- [ ] **Step 3: Read** `node_modules/next/dist/docs/01-app` on client components and `useSearchParams` Suspense requirements before writing the pages. Then build the UI with existing `components/ui/*` and `PageHeader`.
- [ ] **Step 4: Browser-verify against staging**, not :3000. Use a separate `next dev` on a port ≥3123 with `.env.staging.local`, if Docker or local Supabase is available. Otherwise record this as unverified.

### Task 5: Multilingual tutorials with fallback

**Files:** Create `modules/tutorials/localization.ts`, `localization.test.ts`, `components/onboarding/tutorial-slot.tsx`. Modify `modules/tutorials/service.ts` (attach localizations; filter by `stepKey`), `lib/api/v1/tutorials.ts` (`?stepKey=&lang=`), `lib/api/admin/tutorials.ts` (CRUD localizations + `step_key`), `app/(site)/(admin)/admin/tutorials/page.tsx` (a "Languages" section in the edit dialog, with per-language URL/title/status), `components/tutorials/player-dialog.tsx` (language switcher).

**Interfaces:**
- Produces: `TUTORIAL_LANGUAGES = ["en","ml","hi","ta"] as const`, and `pickLocalization(tutorial: { youtubeUrl: string; title: string; localizations: {language; youtubeUrl; title; status}[] }, lang): { language; youtubeUrl|null; title; fellBack: boolean }`. The order is requested → en → first published → the base `tutorials.youtube_url` (treated as `en`). `youtubeUrl` is null when `parseTutorialVideo` rejects it.
- [ ] **Step 1: Write the failing tests** (**Review Focus 4**):
  - Only `ml` published, requesting `ta`, returns `ml` with `fellBack:true`.
  - A draft localization is never picked.
  - No localization plus an invalid base URL returns `youtubeUrl:null`.
  - Requesting `en` when `en` exists returns `fellBack:false`.
- [ ] **Step 2: Run** them and expect a FAIL. Implement, then run and expect a PASS. Run `modules/tutorials/*.test.ts`.
- [ ] **Step 3:** `TutorialSlot` renders the thumbnail and player when `youtubeUrl` is set. Otherwise it renders a text card ("Video coming soon in your language", plus the description). It records `onboarding_tutorial_played` on open.

### Task 6: Tours and demo mode

**Files:** Rename/extend `lib/dashboard/product-tour.ts` → keep the export names and add `lib/dashboard/tours.ts`. Create `tours.test.ts`, `modules/onboarding/demo-fixtures.ts` + test, `components/onboarding/demo-sandbox.tsx`, `app/(site)/onboarding/demo/page.tsx`. Add `data-tour` attributes on the India Post connection form, the orders "Book" button and the labels page.

**Interfaces:**
- Produces: `TOURS: Record<"dashboard"|"connect_india_post"|"book_first_order"|"print_label", { path: string; steps: DriveStep[] }>` and `startTour(id, { onComplete })`. Every booking/submit step uses `disableActiveInteraction: true` and has no `onNextClick` that clicks the element.
- `demo-fixtures.ts`: `DEMO_ORDERS` (5 orders, fake names and the `DEMO-` prefix) and `simulateBooking(order): { barcode: "DEMO" + 9 digits + "IN"; status: "BOOKED" }`. These are pure. The sandbox page imports no `api` helper.
- [ ] **Step 1: Write the failing tests.**
  - `tours.test.ts`: every step's element selector is `[data-tour='…']` or `#main-content`. Steps whose `data-tour` contains `book`/`submit` set `disableActiveInteraction`.
  - `demo-fixtures.test.ts`: `simulateBooking` never returns a real-looking prefix, because the barcode always starts with `DEMO`.
  - A static test reads `components/onboarding/demo-sandbox.tsx` and `app/(site)/onboarding/demo/page.tsx` as text and asserts they contain no `"@/lib/hooks/use-api"` or `fetch(` import or call.
- [ ] **Step 2: Run** them, expect a FAIL, implement, then expect a PASS. Demo pages show a persistent "Demo — nothing here is real" ribbon. Demo events are **not** recorded, apart from one `onboarding_demo_started`, which the spec allows as onboarding telemetry. Drop that too if the spec says no analytics at all.

### Task 7: Support card

**Files:** Create `modules/onboarding/support-summary.ts` + test, `components/onboarding/support-card.tsx`. Add the route `GET onboarding/support-summary`.

**Interfaces:**
- `buildSupportSummary(input: { orgId: string; orgName: string; planName: string|null; steps: EvaluatedStep[]; indiaPostEnv: string|null; contractId: string|null }): { text: string; fields: Record<string,string> }`. It includes the workspace short id (first 8 chars), plan, each step's status, blocked reasons as **codes** and the contract masked as `••••1234`. It excludes `last_error`, credentials, tokens and phones.
- The card shows the "Need help?" button, a WhatsApp support deep link (`wa.me/<platform support number from existing support settings>` with `text` = summary), and a copy-to-clipboard action. Clicking it records `onboarding_help_requested` and sets nothing else.
- [ ] **Step 1: Write the failing test** (**Review Focus 3**). Feed in facts where `last_error` contains `password=hunter2` and a token-looking string. Assert the output contains neither `hunter2` nor `eyJ`, and that `contractId "CT12345678"` renders as `••••5678`.
- [ ] **Step 2: Run** it, expect a FAIL, implement, then expect a PASS.

### Task 8: Super Admin onboarding dashboard

**Files:** Create `modules/onboarding/admin.ts` + test, `lib/api/admin/onboarding.ts`, `app/(site)/(admin)/admin/onboarding/page.tsx`. Modify `lib/api/admin/handle.ts` (route `onboarding`), `lib/admin/nav.ts` (+ test).

**Interfaces:**
- `onboardingMetrics(rows)`: `{ workspaces, welcomeCompleted, activated, activationRate, medianHoursToFirstBooking, needsAssistance, blocked }`.
- `onboardingFunnel(rows)`: one count per step in `STEP_KEYS` order (completed or skipped), starting with `signed_up`.
- `filterWorkspaces(rows, { status?: "activated"|"in_progress"|"stalled"|"needs_assistance"|"blocked"; step?: StepKey; q?: string; createdFrom?; createdTo? })`. Stalled means no step change for 72h and not activated.
- `workspacesCsv(rows): string`, built with `toCsv` + `UTF8_BOM`. Columns: org id, name, created, progress, activated_at, current step, blocked reasons. No phone or email.
- Admin routes:

  | Method | Path | Purpose |
  |---|---|---|
  | GET | `onboarding` | metrics, funnel and a page of rows |
  | GET | `onboarding/export` | CSV download |
  | POST | `onboarding/:orgId/actions` | `{ action: "set_step"\|"clear_step"\|"reset_welcome"\|"pause_followups"\|"resume_followups"\|"send_followup", stepKey?, status?, note? }` |

  Each action writes `audit_logs { organization_id, actor_id, action: "onboarding.admin."+action, entity_type:"onboarding", after }`. Admin-built rows are computed in batch: facts are loaded per org for the current page only (page size 50).
- [ ] **Step 1: Write the failing tests.** Cover metrics and funnel on 3 fixture rows. The stalled filter uses a fixed `now`. The CSV escapes a comma in the org name. Each admin action asserts one `audit_logs` insert, using a fake client.
- [ ] **Step 2: Run** them, expect a FAIL, implement, then expect a PASS. Build the page from `DataTable`, `PageHeader` and `StatusBadge`, with an action dialog. A server feature check shows a "disabled" notice when the flag is off.

### Task 9: WhatsApp follow-ups

**Files:** Create `modules/onboarding/followups.ts` + test, `app/api/cron/onboarding/route.ts`. Modify `modules/vachat/platform-config.ts` (+ `admin-settings.ts` and the admin VaChat settings UI): add `onboarding_followup_templates jsonb` to platform settings in the Task 1 migration. Add a WhatsApp opt-out toggle on Getting Started.

**Interfaces:**
- `FOLLOWUP_RULES`:

  | rule_key | sent when |
  |---|---|
  | `welcome_incomplete_24h` | welcome not completed 24h after org creation |
  | `credentials_pending_48h` | `india_post_credentials` not completed 48h after creation |
  | `awb_pending_72h` | `awb_series` not completed after 72h |
  | `first_booking_pending_5d` | setup core done but `first_booking` not done 5 days after creation |
  | `blocked_step_24h` | any step blocked for ≥24h |

  Each rule sends at most once per org (`dedupe_key = "onb:"+orgId+":"+rule_key`). Template name and language come per rule from `onboarding_followup_templates`. A rule with no template is skipped (`template_unset`).
- `dueFollowups(input: { now: Date; orgCreatedAt: string; state: OnboardingState; alreadySent: Set<string>; optOut: boolean; paused: boolean; templates: Record<string,{name:string;language:string}|undefined> }): string[]`. Returns nothing when activated, opted out, paused, or outside 09:00–20:00 Asia/Kolkata.
- `runOnboardingFollowups(admin, { now, limit=25 })`. It walks enabled orgs created in the last 30 days. The recipient is the OWNER's `profiles.whatsapp_number`. It inserts an `onboarding_followups` row first; if the unique dedupe conflicts, it skips. Then it calls `sendVachatPlatformTemplate` and `upsertVachatNotificationLog` with `external_ref = "postbus:onboarding:"+orgId+":"+rule`, and updates the status. The cron route uses `authorizeCron`.
- [ ] **Step 1: Write the failing tests** (**Review Focus 5**):
  - `now` at 21:30 IST returns `[]`.
  - Activated returns `[]`.
  - `optOut` returns `[]`.
  - A rule in `alreadySent` is not returned.
  - 49h after creation with credentials pending returns `["welcome_incomplete_24h","credentials_pending_48h"]` when the welcome is not complete.
  - `runOnboardingFollowups` with a fake client whose followups insert raises a unique violation sends nothing.
- [ ] **Step 2: Run** them, expect a FAIL, implement, then expect a PASS.

### Task 10: Verification and report

- [ ] Run `npx vitest run --exclude "**/*.pg.test.ts" modules/onboarding modules/tutorials lib/api lib/dashboard lib/admin components/onboarding`. All must pass.
- [ ] Typecheck the changed files with `tmp/tsconfig.onboarding-check.json`, which extends the root config with `include` = the new and changed files. Then delete it.
- [ ] Run `npx eslint` on the changed files.
- [ ] Write `docs/POSTBUS_ONBOARDING_ACTIVATION_REPORT.md`. It covers changed files, the migration (unapplied), features, test output, limitations (demo is client-only; the browser verification status; spec text not received verbatim) and the remaining config. That config is `ONBOARDING_V2_ENABLED`, `ONBOARDING_V2_ORG_ALLOWLIST`, the VaChat follow-up templates approved in Meta, a Coolify scheduled task calling `POST /api/cron/onboarding` every 15 min, tutorial localizations uploaded, and the migration applied after the user's yes.
- [ ] Save a memory file for the project state.
