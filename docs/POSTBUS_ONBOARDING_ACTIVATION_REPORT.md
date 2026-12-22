# PostBus Smart Customer Onboarding & Activation — Build Report

Date: 2026-12-05 · Branch: working tree on `fix/auth-session-stability` (nothing committed, nothing deployed)
Plan: `docs/superpowers/plans/2026-12-05-smart-onboarding-activation.md`

## Status

| Item | State |
|---|---|
| Code | Written, uncommitted |
| Migration `20261205100000_onboarding_activation.sql` | **Applied on prod 2026-12-05** (`hgacoeoovjxkzfbesmvl`, with your approval). Additive and inert while the flag is off; RLS and grants verified |
| Feature flag | Off by default (`ONBOARDING_V2_ENABLED`) — everything is invisible until turned on |
| Unit tests | 13 onboarding suites + PGlite migration proof pass |
| Browser check | **Not done** — no Docker here, so no local Supabase staging |

## What it does

**Merchant side** (only for workspaces in scope of the flag)
- **Welcome popup** on `/dashboard` for new workspace owners/admins: 6 questions (India Post contract? API credentials? Shopify? monthly volume? team size? language). Answers build a personalised plan. Existing customers who already finished setup (or already booked) never see it.
- **Getting Started** at `/onboarding` (when the user has a workspace) with progress %, current step, per-step tutorial, help/skip buttons, support card. `/onboarding/welcome` re-opens the wizard.
- **Dashboard checklist card** (dismissible per user; disappears once activated).
- **9 steps auto-completed on the server** from real data: business profile, India Post credentials, Customer/Contract IDs, AWB barcode series, sender address, Shopify, first booked shipment, first label, team invite. Statuses: Not Started / In Progress / Completed / Skipped / Blocked / Needs Assistance. Real evidence always beats a manual override. Blocked carries a reason (connection error, AWB exhausted, Shopify error).
- **Tutorials in EN / ML / HI / TA** per step, falling back to English, then any published version; the slot shows a friendly "coming soon" instead of a broken player.
- **Guided tours** (driver.js) on India Post settings, Orders and Labels via `data-tour` anchors. Tours only highlight — page interaction is disabled during a tour, so they never submit a booking.
- **Demo mode** at `/onboarding/demo`: 5 fake orders, simulated booking (`DEMO…IN` barcodes). Fully client-side; never calls an API.
- **Support card**: plan status, step statuses, masked IDs (`••••1234`), WhatsApp support link. Never includes credentials, tokens or raw errors.

**Super Admin** (`/admin/onboarding`, nav item "Onboarding")
- Metrics (signed up, activated, activation rate, median hours to activation, blocked, needs help, stalled > 72h), step funnel, filterable table (status / current step / search / created date), CSV export.
- Per-workspace actions: mark step skipped / needs assistance / clear, reset welcome, pause/resume follow-ups, send a follow-up now. Every action is written to `audit_logs` as `onboarding.admin.<action>`.
- Follow-up template editor (pick the VaChat template per rule).
- `/admin/tutorials` edit dialog: link a tutorial to a step, add per-language versions with draft/published.

**WhatsApp follow-ups** (VaChat platform templates, `POST /api/cron/onboarding`)
- Rules: welcome incomplete 24h, credentials pending 48h, AWB pending 72h, first booking pending 5 days, step blocked 24h.
- Sent only 09:00–20:00 IST, to the owner's signup WhatsApp number, at most once per workspace per rule (unique dedupe key), one per workspace per run, max 25 per run. Never to activated, opted-out or admin-paused workspaces, or when no template is set. Every send is logged in the VaChat notification log.

**Analytics**: `onboarding_events` table (unique dedupe key, so replays don't double count) mirrored to PostHog once per new row. Properties are allow-listed and stripped of emails/phones/long strings.

**Security**: everything is scoped by `organization_id`; RLS lets members read only their own workspace's onboarding rows; events/follow-ups are admin-only; writes require `settings.manage`; reads `orders.read`; admin routes require platform admin and 404 when the flag is off.

## Final review fixes

A fresh reviewer found no critical issues and 4 important ones. All were fixed with tests that failed first:
- A rejected India Post login (status PENDING + an error) now shows as **Blocked** with a "connection error" reason. Before, it showed "In progress".
- Workspaces that have activated or booked never get "finish setup" WhatsApp nudges, and the checklist does not come back, even if a step later regresses.
- "Step blocked 24h" now measures from when the step became blocked (new `blocked_since` column), not from the last completion.
- The admin dashboard is read-only. Existing customers seen for the first time get `activated_at` from their first booking, and are kept out of PostHog, so funnels and time-to-activate are not skewed.
- Also fixed: a manual skip/help hid the blocked reason; a workspace with only a non-default pickup address never completed "sender address"; the WhatsApp support button opened a blank tab and sent the current tab away.

Deferred minors: quiet hours are checked once per sweep, and admin "Send now" ignores quiet hours; some UUID tutorial ids are dropped from analytics; an auto-skipped Shopify step still shows Skip; published translations of draft tutorials are readable by members; with the flag off, every dashboard page polls a 404 every 30s.

## Files

New
- `supabase/migrations/20261205100000_onboarding_activation.sql`
- `modules/onboarding/` — `flag.ts`, `steps.ts`, `facts.ts`, `service.ts`, `events.ts`, `support-summary.ts`, `admin.ts`, `followups.ts`, `demo-fixtures.ts` (+ tests, incl. `admin-load.test.ts`, `migration.pg.test.ts`)
- `modules/tutorials/localization.ts`, `localization-admin.ts` (+ test)
- `lib/api/v1/onboarding.ts`, `lib/api/admin/onboarding.ts`
- `lib/dashboard/tours.ts` (+ test), `lib/hooks/use-onboarding.ts`
- `components/onboarding/*` (checklist, step row, wizard, getting started, tutorial slot, support card, tour runner, host, demo sandbox, step meta)
- `components/admin/tutorial-languages.tsx`
- `app/(site)/onboarding/welcome/page.tsx`, `app/(site)/onboarding/demo/page.tsx`, `app/(site)/(admin)/admin/onboarding/page.tsx`
- `app/api/cron/onboarding/route.ts`

Modified
- `lib/api/v1/dispatch.ts`, `lib/api/v1-permissions.ts` (+ test), `lib/api/admin/handle.ts`, `lib/api/admin/tutorials.ts`
- `lib/admin/features.ts`, `lib/admin/nav.ts` (+ test)
- `components/dashboard/india-post-onboarding-host.tsx` (old India Post dialog suppressed for v2 workspaces)
- `app/(site)/onboarding/page.tsx`, `app/(site)/dashboard/page.tsx`, `app/(site)/(admin)/admin/tutorials/page.tsx`
- `app/(site)/dashboard/orders/page.tsx`, `labels/page.tsx`, `integrations/india-post/page.tsx` (only `data-tour` wrappers/attributes)

## Tests

- `npx vitest run modules/onboarding modules/tutorials lib/dashboard/tours.test.ts lib/admin/nav.test.ts lib/api/v1-permissions.test.ts --exclude "**/*.pg.test.ts"` — 16 files / 95 tests pass.
- `npx vitest run modules/onboarding/migration.pg.test.ts` — 5/5 pass: migration applies twice, members see only their own workspace, events hidden from merchants, only manual statuses/known steps/known languages accepted, dedupe keys unique.
- Typecheck of all touched files: clean. ESLint: clean.
- Full suite: the remaining failures are all in files this work did not touch (affiliates, billing quota, labels template, bulk Excel, manifests, etc.).

## Limitations

- Not checked in a browser (no Docker/local Supabase). Turn it on for one staging workspace first.
- The original spec arrived as a summary, not verbatim; anything it had beyond the plan is not built.
- Admin dashboard evaluates the 300 most recent in-scope workspaces live (about 14 reads each per load); older ones are not counted. Consider caching before enabling for all workspaces.
- An India Post session that breaks *after* connecting still shows Completed: nothing records token-refresh failures on the connection row.
- Demo mode is client-only (no saved demo data).
- The existing dashboard product tour is deferred for v2 workspaces so it doesn't collide with the welcome popup.
- Welcome answers about volume/team size are used only for the personalised plan text, not for routing.

## To turn it on

1. ~~Apply migration~~ — done on prod 2026-12-05.
2. Set `ONBOARDING_V2_ENABLED=true` and `ONBOARDING_V2_ORG_ALLOWLIST=<org ids, comma separated>` (or `all`) in Coolify.
3. Get the follow-up WhatsApp templates approved in Meta (one body variable: first name), then pick them on `/admin/onboarding`.
4. Add a Coolify scheduled task: `POST /api/cron/onboarding` every 15 minutes with the cron secret.
5. On `/admin/tutorials`, link tutorials to steps and upload ML/HI/TA versions.
