# PostBus Sidekick Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an in-dashboard assistant ("Sidekick") that answers merchants' questions from their own workspace data and a help base, does safe fixes after a Confirm click, and escalates to a ticket in the PostBus admin panel.

**Architecture:** Pull the OpenRouter tool loop out of the AI Accountant into `modules/agent-core`, then build `modules/sidekick` on top of it: read tools, propose-only action tools that save pending actions, and a confirm endpoint that runs the same service functions the dashboard buttons use. The merchant UI is a right-side Sheet opened from the topbar, and the admin UI is a new tickets page.

**Tech Stack:** Next.js (repo version, so read `node_modules/next/dist/docs/` before route/UI work), Supabase Postgres + RLS, zod, OpenRouter via `modules/openrouter/platform-config`, TanStack Query, vitest (+ PGlite `*.pg.test.ts`).

**Spec:** `docs/superpowers/specs/2026-12-01-postbus-sidekick-design.md`

## Global Constraints

- `.env.local` is PRODUCTION. Develop and verify against local/staging Supabase (`.env.staging.local`). Never run migrations or mutations from :3000.
- No new dependencies. No AI SDK.
- Every tool and query takes `organizationId` from `TenantContext`, never from model arguments.
- Sidekick is free: no wallet charge, AI-credit deduction or quota. Record `model`, `tokens_in`, `tokens_out` per assistant message.
- Nothing changes merchant data without a Confirm click on a pending action owned by the same user + org, status `pending`, and not expired (15 min).
- Permissions: book / re-validate / fix address need `orders.write`. Retry booking also needs role OWNER or ADMIN (`FORCE_BOOK_ROLES`). Recharge needs `org.billing`. Ticket: any member.
- Threads are private to `created_by`. PostBus admins read only threads attached to a ticket (service role).
- Feature flag `SIDEKICK_ENABLED` (env, default off). The launcher and all `/api/v1/sidekick/*` routes 404 when off. It is not turned on in production until the team has reviewed `content/sidekick-help/*.md`.
- Ticket numbers: `PBS-YYYY-NNNN`, per year, global.
- Per-user rate limit on `POST sidekick/ask`: `rateLimit(\`sidekick:${ctx.userId}\`, 20, 60_000)`.

## Review Focus

1. **Double confirm / double click on a retry card.** The second confirm must return the first result and not schedule a second booking. (Task 6 test `confirm is idempotent`.)
2. **Stale card.** A card confirmed after the order changed state (for example, already booked) must re-check, refuse with a reason, and not act. (Task 6 test `rechecks state at confirm`.)
3. **Another user's or org's action/thread id.** These must 404, never leak. (Task 2 RLS test, Task 6 test `rejects other user's action`.)
4. **Model asks for an order id that isn't in the org.** The tool returns "not found", not another org's row. (Task 4 test `get_order is org-scoped`.)
5. **OpenRouter down or timing out.** The merchant gets a clear "temporarily unavailable" message, nothing is saved as an assistant answer, and the "Talk to PostBus team" button still works. (Task 7 test `provider failure`.)

---

### Task 1: Shared agent core, with the AI Accountant moved onto it

**Files:**
- Create: `modules/agent-core/loop.ts`, `modules/agent-core/tools.ts`, `modules/agent-core/loop.test.ts`
- Modify: `modules/ai-accountant/assistant/run.ts`, `modules/ai-accountant/assistant/tools.ts`

**Interfaces:**
- Produces (`tools.ts`):
  - `type AgentToolDef<S extends z.ZodTypeAny, C> = { description: string; schema: S; parameters: Record<string, unknown>; run: (ctx: C, args: z.infer<S>) => Promise<unknown> }`
  - `defineTool<S, C>(def)`
  - `toolSpecs(tools: Record<string, AgentToolDef<any, C>>)` (OpenRouter `tools` array)
  - `runTool<C>(tools, ctx: C, name: string, rawArgs: string): Promise<{ ok: boolean; result?: string; error?: string }>` (12_000-char cap, same error strings as today)
- Produces (`loop.ts`):
  - Moves `ChatMessage`, `ToolCall`, `Completion`, `ChatFetch` here and exports them.
  - `openRouterFetch(title: string): ChatFetch`
  - `runAgentLoop<C>(input: { messages: ChatMessage[]; tools: Record<string, AgentToolDef<any, C>>; ctx: C; model: string; apiKey: string; chat: ChatFetch; maxRounds?: number /* 4 */; maxCallsPerRound?: number /* 6 */; temperature?: number /* 0.1 */ }): Promise<{ answer: string; toolLog: Array<{ name: string; arguments: string; ok: boolean; result?: string; error?: string }>; tokensIn: number; tokensOut: number }>`. It throws `Error("empty answer")` on an empty final message.

- [ ] **Step 1:** Write `loop.test.ts`: `runs tools then answers` (a fake chat returns a tool_call, then text, and the asserted toolLog has 1 ok entry); `forces tool_choice none on last round` (the last call body has `tool_choice: "none"` when the fake keeps calling tools; 5 calls total at maxRounds 4); `caps calls per round at 6`; `sums tokens`; `throws on empty answer`.
- [ ] **Step 2:** Run `npx vitest run modules/agent-core/loop.test.ts` and expect FAIL (module missing).
- [ ] **Step 3:** Implement `tools.ts` and `loop.ts` by moving the existing logic out of `run.ts`/`tools.ts`. The AI Accountant tool `run` becomes `(ctx: { supabase; organizationId }, args)`.
- [ ] **Step 4:** Refactor `askAiAccountant` to call `runAgentLoop` (quota + refund logic stays in `run.ts`).
- [ ] **Step 5:** Run `npx vitest run modules/agent-core modules/ai-accountant lib/api/v1/ai-accountant.test.ts` and expect PASS with **no changes to existing AI Accountant tests**.
- [ ] **Step 6:** Commit `refactor: extract shared agent loop from AI Accountant`.

### Task 2: Sidekick schema + RLS

**Files:**
- Create: `supabase/migrations/20261202100000_sidekick.sql`, `modules/sidekick/rls.pg.test.ts` (copy the PGlite harness style from `modules/support/rls.pg.test.ts`)

**Interfaces — produces tables:**
- `sidekick_threads(id uuid pk, organization_id fk, created_by uuid fk profiles, title text, created_at, updated_at, last_admin_reply_at timestamptz null, merchant_seen_at timestamptz null)`
- `sidekick_messages(id, organization_id, thread_id fk cascade, role text check in ('user','assistant','action','admin','system'), content jsonb, tool_calls jsonb null, page_context jsonb null, model text null, tokens_in int null, tokens_out int null, created_at)`
- `sidekick_pending_actions(id, organization_id, thread_id, user_id, kind text check in ('retry_bookings','book_ready_orders','fix_order_address','wallet_recharge','create_ticket'), payload jsonb, preview jsonb, status text check in ('pending','running','done','failed','cancelled','expired') default 'pending', result jsonb null, expires_at timestamptz, created_at, decided_at null)`
- `sidekick_tickets(id, organization_id, thread_id unique fk, public_number text unique, status text check in ('open','waiting_merchant','resolved') default 'open', summary text, page_context jsonb, assigned_to uuid null, created_by uuid, created_at, updated_at, resolved_at null)`
- `sidekick_ticket_counters(year int pk, last_value int)` + `next_sidekick_ticket_number() returns text` (security definer, `PBS-YYYY-NNNN`, zero-padded 4, IST year)
- RLS: threads/messages/pending_actions select/insert/update only where `organization_id` is an org the user belongs to **and** `created_by`/`user_id = auth.uid()` (messages via the thread). Tickets: select for the thread owner, insert only through the API (service role). Revoke anon.

- [ ] **Step 1:** Write `rls.pg.test.ts`: `user sees own thread`, `same-org other user cannot see thread or messages`, `other org cannot see`, `cannot update another user's pending action`, `ticket numbers are sequential PBS-2026-0001, PBS-2026-0002`, `anon has no access`.
- [ ] **Step 2:** Run `npx vitest run modules/sidekick/rls.pg.test.ts` and expect FAIL.
- [ ] **Step 3:** Write the migration.
- [ ] **Step 4:** Run it again and expect PASS.
- [ ] **Step 5:** Commit `feat(sidekick): schema and RLS`. **Do not apply to prod.**

### Task 3: Help base

**Files:**
- Create: `content/sidekick-help/getting-started.md`, `india-post-booking.md`, `order-errors.md`, `wallet-and-plan.md`, `modules/sidekick/help.ts`, `modules/sidekick/help.test.ts`

**Interfaces:**
- Produces: `loadHelp(): Promise<Array<{ slug: string; title: string; body: string }>>` (reads the folder once, cached), `helpForPrompt(): Promise<string>`, `searchHelp(query: string): Promise<Array<{ slug; title; excerpt }>>` (keyword score over headings + body, top 3).

- [ ] **Step 1:** Draft the four pages **from the code**, citing real page paths and labels:
  - The India Post setup order and the booking-queue states (`modules/booking-queue/state.ts`).
  - Common `last_error_code` meanings (grep `modules/india-post` for codes) and which ones are retried vs fixed.
  - The wallet pays for WhatsApp + AI only. The plan shipment allowance limits bookings (`modules/billing/usage.ts`). How to recharge, and how to upgrade.
  - Each page starts with `> DRAFT — needs PostBus team review`.
- [ ] **Step 2:** Write `help.test.ts`: `loads four pages`, `searchHelp("pincode") ranks order-errors first`, `searchHelp("recharge") returns wallet-and-plan`.
- [ ] **Step 3:** Implement `help.ts` and run `npx vitest run modules/sidekick/help.test.ts`, expecting PASS.
- [ ] **Step 4:** Commit `feat(sidekick): draft help base`.

### Task 4: Read tools

**Files:**
- Create: `modules/sidekick/context.ts`, `modules/sidekick/tools/read.ts`, `modules/sidekick/tools/navigate.ts`, `modules/sidekick/tools/read.test.ts`

**Interfaces:**
- Produces: `type SidekickCtx = { supabase: SupabaseClient; tenant: TenantContext; threadId: string; page: PageContext }`; `type PageContext = { path: string; entityType?: "order" | "shipment" | "manifest"; entityId?: string }` (zod `pageContextSchema`, path ≤ 200 and must start with `/dashboard`).
- Produces `READ_TOOLS` (each via `defineTool`):
  - `get_india_post_setup()` → `{ connected: boolean; contractConfigured: boolean; pickupOfficeSet: boolean; bookingQueueEnabled: boolean; readyToBook: number; planShipmentsRemaining: number | null; nextStep: string; link: string }`
  - `get_order({ order: string })` (accepts the uuid or the merchant-visible order number) → uses `getOrder` from `modules/orders/service.ts` plus the queue item and shipment, giving `{ id, number, status, queueState, lastError, lastErrorCode, bookedAt, barcode, address: { pincode, city, state }, link }`. No nested AI call.
  - `find_orders({ status?: "failed" | "ready" | "invalid"; limit?: number /* ≤20 */ })` → `listQueueItems` mapped to the same shape (no address).
  - `get_booking_queue_summary()` → `queueSummary`.
  - `get_wallet()` → `getWalletOverview` + the last 5 `listWalletTransactions` rows, with amounts in paise.
  - `get_plan_usage()` → `getQuotaSnapshot`.
  - `search_help({ query: string })` → `searchHelp`.
  - `navigate({ destination: NavDestination })` → `{ link, label }`. `NavDestination` is an enum whitelist: `orders, booking_queue, india_post_settings, wallet, billing, manifests, shipments, team, integrations`. The routes are taken from the sidebar config.

- [ ] **Step 1:** Write `read.test.ts` with mocked services: `get_order is org-scoped` (passes `tenant.organizationId`, ignores any org in args, and returns `{ error: "Order not found" }` for a foreign id); `get_india_post_setup nextStep when not connected` → link `/dashboard/integrations/india-post`; `find_orders caps limit at 20`; `navigate rejects unknown destination`.
- [ ] **Step 2:** Run `npx vitest run modules/sidekick/tools/read.test.ts` and expect FAIL.
- [ ] **Step 3:** Implement. Read every service's real signature before calling it.
- [ ] **Step 4:** Run it again and expect PASS. Commit `feat(sidekick): read tools`.

### Task 5: Propose-only action tools

**Files:**
- Create: `modules/sidekick/actions/store.ts`, `modules/sidekick/actions/propose.ts`, `modules/sidekick/actions/propose.test.ts`

**Interfaces:**
- Produces (`store.ts`): `createPendingAction(ctx: SidekickCtx, kind: ActionKind, payload: unknown, preview: ActionPreview): Promise<{ actionId: string; preview: ActionPreview }>` with `expires_at = now + 15 min`; `type ActionPreview = { title: string; items: Array<{ label: string; detail?: string }>; skipped: Array<{ label: string; reason: string }>; confirmLabel: string }`.
- Produces `ACTION_TOOLS` (each returns `{ actionId, preview }` or `{ error }` and **never mutates merchant data**):
  - `propose_retry_bookings({ orders: string[] /* ≤50 */ })`. It requires OWNER/ADMIN, otherwise `{ error: "Only the owner or an admin can retry bookings." }`. It runs `evaluateOwnedBookingRetry` per shipment: eligible ones go to `items`, the rest to `skipped` with the returned reason. Validation/contract failures are skipped with "Fix the order details first".
  - `propose_book_ready_orders({ orders?: string[] })` requires `orders.write`. The default is all READY_FOR_BOOKING (via `listReadyOfficeGroups`), and the payload stores the office ids.
  - `propose_fix_order_address({ order: string; pincode?: string /* ^\d{6}$ */; city?; state?; line1?; line2? })` requires `orders.write`. The preview shows old → new.
  - `propose_wallet_recharge({ amountRupees: number /* 100–100000 */ })` requires `org.billing`. The preview includes the GST quote from `quoteRecharge`.
  - `create_support_ticket({ summary: string /* 10–1000 */ })`, any member.

- [ ] **Step 1:** Write `propose.test.ts`: `retry refused for PACKER`, `retry splits eligible and skipped`, `fix address rejects 5-digit pincode`, `recharge refused without org.billing`, `no merchant table is written` (the mocked supabase sees inserts only into `sidekick_pending_actions`).
- [ ] **Step 2:** Run it and expect FAIL. **Step 3:** Implement. **Step 4:** Run it again and expect PASS.
- [ ] **Step 5:** Commit `feat(sidekick): propose-only action tools`.

### Task 6: Confirm / cancel executor

**Files:**
- Create: `modules/sidekick/actions/execute.ts`, `modules/sidekick/actions/execute.test.ts`

**Interfaces:**
- Consumes: pending action rows (Task 2), `scheduleForceRetryBooking`, `dispatchOfficeGroup`, `updateOrderShippingAddress` + `revalidateItems`, `next_sidekick_ticket_number`.
- Produces: `confirmAction(supabase, tenant: TenantContext, actionId: string): Promise<{ status: "done" | "failed"; result: ActionResult; clientEffect?: { openRecharge: { amountPaise: number } } }>` and `cancelAction(supabase, tenant, actionId): Promise<{ status: "cancelled" }>`; `type ActionResult = { message: string; applied: string[]; skipped: Array<{ label: string; reason: string }> }`.
- Behaviour: it loads the row by id + org + `user_id = tenant.userId` (otherwise `RESOURCE_NOT_FOUND`). If the status is already `done`/`failed`, it returns the stored result (idempotent). If expired, it marks it `expired` and returns `VALIDATION_ERROR "This suggestion expired. Ask Sidekick again."`. Then it **re-checks the permission and current state** (retry re-runs `evaluateOwnedBookingRetry` per shipment), executes, stores the result, and appends an `action` message to the thread. `wallet_recharge` doesn't run anything on the server: it returns `clientEffect.openRecharge`. `create_ticket` inserts `sidekick_tickets` (via the service role) and an `assistant` message "Ticket PBS-… created…".

- [ ] **Step 1:** Write `execute.test.ts`: `confirm is idempotent` (two calls → one `scheduleForceRetryBooking` per shipment); `rechecks state at confirm` (an item that is now ineligible goes to skipped and is not scheduled); `rejects other user's action`; `expired action refused`; `cancel then confirm is refused`; `ticket gets PBS number`.
- [ ] **Step 2:** Run it and expect FAIL. **Step 3:** Implement, claiming the row with `update … set status='running' where status='pending'` compare-and-set; a row stuck in `running` > 5 min is reported as failed. **Step 4:** Run it again and expect PASS.
- [ ] **Step 5:** Commit `feat(sidekick): confirm and cancel actions`.

### Task 7: Ask runner, threads, merchant API

**Files:**
- Create: `modules/sidekick/run.ts`, `modules/sidekick/prompt.ts`, `modules/sidekick/threads.ts`, `modules/sidekick/flag.ts`, `lib/api/v1/sidekick.ts`, `modules/sidekick/run.test.ts`, `lib/api/v1/sidekick.test.ts`
- Modify: `lib/api/v1/dispatch.ts` (register the handler), `lib/api/v1-permissions.ts` (`sidekick` root → `null`, open to every member; actions check their own permissions), `.env.example` (`SIDEKICK_ENABLED=false`)

**Interfaces:**
- Produces: `sidekickEnabled(): boolean`; `askSidekick(supabase, tenant, raw: unknown, chat?: ChatFetch): Promise<{ threadId: string; answer: string; actions: Array<{ actionId: string; kind: ActionKind; preview: ActionPreview }>; tools: Array<{ name: string; ok: boolean }> }>` with body `{ question: string 2–1000; threadId?: uuid; page: PageContext }`; `listThreads`, `getThread` (messages incl. action cards with their current status, admin replies; it marks `merchant_seen_at`); `unreadCount(supabase, tenant)`.
- The system prompt (`prompt.ts`) includes: role, today (IST), page context, the user's role + permissions, the full `helpForPrompt()`, and these rules: answer only from tools/help; say "I'm not sure" and offer a ticket when unsure; never claim an action happened (actions need Confirm); finance questions → point to AI Accountant; ₹ with Indian grouping.
- Routes: `GET sidekick/threads`, `GET sidekick/threads/:id`, `GET sidekick/unread`, `POST sidekick/ask`, `POST sidekick/actions/:id/confirm`, `POST sidekick/actions/:id/cancel`. All 404 when the flag is off. `ask` is rate-limited per the Global Constraints.

- [ ] **Step 1:** Write `run.test.ts`: `stores user + assistant messages with tokens and model`; `returns action cards created during the loop`; `provider failure` (chat throws → `PROVIDER_ERROR` "Sidekick is temporarily unavailable…", with no assistant message saved and the user message kept); `foreign threadId → not found`. Write `sidekick.test.ts`: `404 when flag off`, `ask rate-limited after 20/min`.
- [ ] **Step 2:** Run `npx vitest run modules/sidekick lib/api/v1/sidekick.test.ts` and expect FAIL. **Step 3:** Implement on `runAgentLoop` with `{...READ_TOOLS, ...ACTION_TOOLS}` and `openRouterFetch("PostBus Sidekick")`. **Step 4:** Run it again and expect PASS.
- [ ] **Step 5:** Commit `feat(sidekick): ask runner and merchant API`.

### Task 8: Admin tickets API

**Files:**
- Create: `modules/sidekick/admin-tickets.ts`, `lib/api/admin/sidekick-tickets.ts`, `modules/sidekick/admin-tickets.test.ts`
- Modify: `lib/api/admin/handle.ts` (`slugs[0] === "sidekick-tickets"`)

**Interfaces:**
- Produces: `listTickets(admin, { status?, q?, page })` (with org name), `getTicket(admin, id)` (ticket + full thread messages incl. tool_calls + page_context), `replyToTicket(admin, adminUserId, id, text: string 1–4000)` (inserts an `admin` message, sets `last_admin_reply_at`, status `waiting_merchant`), `setTicketStatus(admin, id, status)`.
- Routes: `GET sidekick-tickets`, `GET sidekick-tickets/:id`, `POST sidekick-tickets/:id/reply`, `PATCH sidekick-tickets/:id`. A merchant message in a ticketed thread sets the ticket back to `open` (add this to `askSidekick` with a test in Task 7's file).

- [ ] **Step 1:** Write tests: `reply makes merchant unread count 1`, `merchant reply reopens ticket`, `status filter`. **Step 2:** Run and expect FAIL. **Step 3:** Implement. **Step 4:** Run and expect PASS. **Step 5:** Commit `feat(sidekick): admin ticket API`.

### Task 9: Merchant Sidekick panel

**Files:**
- Create: `components/sidekick/sidekick-launcher.tsx`, `sidekick-panel.tsx`, `message-list.tsx`, `action-card.tsx`, `suggestions.ts`, `use-page-context.ts`
- Modify: `components/dashboard/topbar.tsx` (launcher button with an unread dot), `components/dashboard/shell.tsx` (mount the panel once so it stays open across navigation)

**Interfaces:**
- Consumes the Task 7 routes. `use-page-context.ts` gives `usePageContext(): PageContext` from `usePathname()` (`/dashboard/orders/[id]` → `entityType: "order"`, and likewise for shipments/manifests).
- Behaviour: Sheet on the right, with its open state in `localStorage` (`postbus.sidekick.open`). It shows a thread list, messages, and the page's suggestions (`suggestions.ts` keyed by path prefix; the defaults are the three top questions). Action cards show Confirm/Cancel. After Confirm they show the result (applied / skipped with reasons), and a `clientEffect.openRecharge` opens `RechargeDialog` with the amount. Pending cards older than 15 minutes show "Expired". Navigation links use `next/link`. The "Talk to PostBus team" button sends `create a support ticket` through ask. Unread polling runs on window focus + every 60s. Hidden when `/api/v1/sidekick/unread` 404s (flag off).

- [ ] **Step 1:** Read `node_modules/next/dist/docs/` on client components + `usePathname`, and the existing Sheet in `components/ui`.
- [ ] **Step 2:** Write `use-page-context.test.ts` (the three entity paths, a plain path, a non-dashboard path → `/dashboard`). Run, FAIL, implement, PASS.
- [ ] **Step 3:** Build the components and run `npm run typecheck` (if it OOMs, use the workaround from memory: `NODE_OPTIONS=--max-old-space-size=8192`).
- [ ] **Step 4:** Commit `feat(sidekick): merchant panel`.

### Task 10: Admin Support tickets page

**Files:**
- Create: `app/(site)/(admin)/admin/support-tickets/page.tsx`, `app/(site)/(admin)/admin/support-tickets/[id]/page.tsx`, `components/admin/sidekick-tickets/*`
- Modify: the admin nav (where the `tutorials` link is defined)

**Behaviour:** The list has status tabs (open / waiting_merchant / resolved), search by org or number, and age. The detail page shows the org, user, page context, the transcript with the tool calls Sidekick ran (collapsed), the action cards and their outcomes, a reply box, and a status select.

- [ ] **Step 1:** Build. **Step 2:** `npm run typecheck`. **Step 3:** Commit `feat(sidekick): admin support tickets page`.

### Task 11: Staging verification

- [ ] **Step 1:** Run the full suite with `npx vitest run modules/agent-core modules/sidekick modules/ai-accountant lib/api/v1/sidekick.test.ts`, then `npm run typecheck`.
- [ ] **Step 2:** Apply the migration to **local/staging Supabase only**, start the staging dev server (preview tool), and set `SIDEKICK_ENABLED=true` in the staging env.
- [ ] **Step 3:** Exercise each top question as a merchant:
  - "how do I book India Post orders" on an unconnected org → the setup next step + a link.
  - On a failed order page, "why did this fail" → the error explained. A retry card as OWNER → Confirm → retry scheduled. The same card again → the same result, no second job.
  - "recharge" → the answer names the wallet or the plan limit correctly. As OWNER, the recharge card opens the Razorpay dialog with the amount.
  - "talk to team" → a PBS ticket. Admin reply → the unread dot → the merchant sees the reply.
  - A PACKER asks for a retry → refused with a reason.
- [ ] **Step 4:** Screenshot the panel and the admin ticket for the handoff. Production rollout (migration on prod + flag) is a separate, user-approved step after the help review.
