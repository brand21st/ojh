# PostBus Sidekick — design

Date: 2026-12-01 · Status: awaiting approval

## Why

Merchants keep messaging the PostBus team to ask how to do things. The top three, in the
team's words: **how to book India Post orders**, **why an order failed**, and **wallet recharge**.
Sidekick is an in-dashboard assistant modelled on Shopify Sidekick. It answers these from the
merchant's own workspace data, does the fix when it's safe (always after an explicit confirm),
and opens a ticket for the PostBus team when it can't help.

Success means fewer "how do I…" messages reaching the team, with merchants getting a correct,
account-specific answer in the panel.

## Goals

- A side panel on every `/dashboard` page, opened from the topbar. It stays open across navigation
  and knows the current page and any record in view (for example, the order id on an order page).
- Answers grounded in the merchant's live data through read-only tools, plus a small written help base.
- Actions as **confirm cards**. The model proposes, the server stores a pending action, and nothing
  changes until the merchant clicks Confirm.
- Navigation: "take me to X" returns a deep link the panel can open.
- Hand-off: escalate to a ticket in a new **Admin → Support tickets** page. Admin replies show up
  in the merchant's Sidekick thread.

## Non-goals (v1)

- Changing settings, team or roles, storefront, products, or billing plans.
- Moving money. A wallet recharge opens the normal Razorpay checkout with the amount prefilled,
  and the merchant pays there.
- Replying to the merchant's own buyers. Support Center / WhatsApp is untouched.
- Replacing the AI Accountant assistant. Finance questions get pointed to it.
- Streaming responses, voice, and vector search.

## Anti-goals (failure even if it "works")

- An action runs without a click on Confirm, or runs with more permission than the clicking user has.
- A confident wrong answer about how PostBus works. When unsure, it says so and offers a ticket.
- Data from another organization appears in a tool result or a prompt.
- A failed model call charges the merchant.

## Constraints

- Next.js in this repo differs from public docs. Read `node_modules/next/dist/docs/` before route/UI work.
- `.env.local` is production. Develop against local/staging Supabase only, and never run migrations from :3000.
- Reuse the existing OpenRouter platform config (`modules/openrouter/platform-config`). No new AI SDK dependency.
- Tenant isolation: every tool takes `organizationId` from the authenticated `TenantContext`, never from model arguments.
- Permissions: `lib/permissions/rbac.ts` `effectivePermissions` (role + overrides). Confirming an action
  re-checks the same permission the equivalent dashboard button requires.

## Approaches considered

- **A. Grow the AI Accountant engine into a shared agent core (chosen).** `modules/ai-accountant/assistant/run.ts`
  already runs a non-streaming OpenRouter tool loop (max 4 rounds, ≤6 calls/round, results capped at 12k chars),
  stores threads/messages, and refunds usage on failure. Extract the loop into a shared module, and give
  Sidekick its own tool set and tables. Chosen because it adds no new dependencies, gives one AI pattern
  across the app, and is already proven on production.
- **B. Vercel AI SDK.** Brings streaming and tool UI helpers, but adds a dependency on an unusual Next version,
  creates a second engine, and still needs custom confirm and permission logic. Rejected for v1.
- **C. External helpdesk bot (Intercom Fin, etc.).** It can't safely read or act on tenant data, and tickets
  would live outside the admin panel. Rejected.

## Design

### 1. Shared agent core — `modules/agent-core/`
Extracted from `ai-accountant/assistant/run.ts`. It handles the tool registry type (zod schema + JSON params +
`run(ctx, args)`), the tool loop, the tool-result truncation, the usage accounting hook, and the error →
`PROVIDER_ERROR` mapping. The AI Accountant is refactored to use it with **no behaviour change**, and its
existing `run.test.ts` must still pass.

### 2. Sidekick tools — `modules/sidekick/tools/`
Read-only (run immediately):
- `get_india_post_setup` — connected?, contract/customer id present?, pickup office set?, wallet balance vs.
  the typical booking cost, and count of orders ready to book. Returns the **next step** plus a deep link.
- `get_order` / `find_orders` — status, India Post error (`last_error`, `last_error_code` from the booking
  queue), and the plain-language explanation (reuse `modules/orders/error-status.ts`).
- `get_booking_queue_summary` — counts by state, plus failed items with their reasons.
- `get_wallet` — wallet balance and recent charges (`modules/wallet/read.ts`). The wallet pays for WhatsApp and AI
  only, not for bookings.
- `get_plan_usage` — the plan's shipment allowance used and remaining (`modules/billing/usage.ts` `getQuotaSnapshot`).
  When a merchant asks about "recharge", Sidekick checks **both** this and `get_wallet`, then tells them which one is
  actually blocking them. If it's the plan limit, it explains that and links the Billing page. It never changes the plan.
  (The team doesn't know which one merchants usually mean, so Sidekick has to work it out each time.)
- `search_help` — returns the relevant help-base sections (see 4).
- `navigate` — maps a named destination to a whitelisted dashboard route.

Action tools (propose only; they never execute):
- `propose_retry_bookings` — retry failed India Post bookings (user decision: Sidekick retries them). It goes
  **only** through the existing guarded path in `modules/india-post/booking-force-retry.ts`
  (`evaluateOwnedBookingRetry` → `scheduleForceRetryBooking`). That keeps same-barcode proof, the 10-minute
  cooldown and the OWNER/ADMIN gate. Orders that path refuses are listed with the reason and never forced. It still
  goes through a confirm card. "Auto" means Sidekick prepares the retry in one go, not that it runs silently.
  Validation/contract failures (which e8e7413 stopped re-queuing) are not retried. Sidekick explains the fix instead,
  and re-validates only after `propose_fix_order_address` corrects the data.
- `propose_book_ready_orders` — enqueue ready orders for booking through the normal booking queue path.
- `propose_fix_order_address` — correct pincode/address fields on an order, then re-queue.
- `propose_wallet_recharge` — OWNER only (`org.billing`); returns a card that opens the existing recharge flow (`modules/wallet/recharge-quote.ts`)
  with the amount prefilled. The merchant pays in Razorpay, so no server-side execute step is needed.
- `create_support_ticket` — also a confirm card, showing the summary that will be sent.

### 3. Confirm-card flow
1. An action tool validates its args, checks the user *could* do it (permission + current state), and inserts
   a `sidekick_pending_actions` row (`id, organization_id, thread_id, user_id, kind, payload, preview, status,
   expires_at`). It returns the preview to the model and the UI.
2. The UI renders a card: title, the affected items, and Confirm / Cancel.
3. `POST /api/v1/sidekick/actions/:id/confirm` loads the row (same org, same user, `status = pending`, not expired),
   re-checks the permission and current state, executes through the **same service function the dashboard
   button uses**, marks it `done` or `failed` with the result, and appends a result message to the thread.
4. Pending actions expire after 15 minutes. Cancel marks them `cancelled`. Every confirm is idempotent.

### 4. Help base
Markdown files in `content/sidekick-help/` (`india-post-booking.md`, `order-errors.md`, `wallet.md`, `getting-started.md`),
written with the PostBus team. They're small enough to include whole in the system prompt in v1. `search_help`
exists so the prompt can later switch to retrieval without changing the tool contract. Answers that need a fact
missing from both tools and help must say so and offer a ticket.

### 5. Data model (new migration)
- `sidekick_threads` (org, created_by, title, status, timestamps)
- `sidekick_messages` (thread, role `user|assistant|tool_card|admin|system`, content jsonb, tool_calls jsonb,
  model, tokens_in/out, page_context jsonb)
- `sidekick_pending_actions` (above)
- `sidekick_tickets` (org, thread_id, public_number, status `open|waiting_merchant|resolved`, summary,
  page_context, assigned_to, timestamps)
- RLS: org members read their org's threads. Admin access goes through the service role in `/admin` routes.

### 6. API — `/api/v1/sidekick/*`
`GET threads`, `GET threads/:id`, `POST ask` (`{threadId?, question, page: {path, entity?}}`),
`POST actions/:id/confirm|cancel`. Admin: `GET/PATCH /api/admin/sidekick-tickets`, `POST …/:id/reply`.

### 7. UI
- `components/sidekick/` — a topbar button, a right-side sheet (persisted open state), thread list, messages,
  confirm cards, suggested prompts per page, and a "Talk to PostBus team" button.
- Admin `app/(site)/(admin)/admin/support-tickets/` — a list filtered by status, plus a ticket view with the chat
  transcript, the merchant's page context, the tools Sidekick ran, and a reply box. A reply posts an `admin`
  message into the thread, and the merchant sees an unread dot on the Sidekick button.

### 8. Usage and billing
**Free for merchants (user decision).** No wallet charge, AI-credit deduction or quota. `agent-core` keeps a usage
hook so the AI Accountant's quota keeps working, and Sidekick passes a no-op. Tokens and model are still recorded
on each message for cost tracking. Abuse control is a per-user rate limit (builder picks the numbers), not billing.

### 9. Calls made after the builder check (author's calls — correct if wrong)
- **Permissions per action:** book / re-validate / fix address need `orders.write`; booking retry also needs OWNER/ADMIN (existing force-retry gate). Recharge cards need
  `org.billing` (OWNER only today). Everyone else is told to ask the owner. Any member can open a ticket.
- **Order error explanation:** tools return deterministic facts only (`last_error`, `last_error_code`, state).
  Sidekick's own model explains them. There's no nested `explainOrderErrorStatuses` call, so nothing is billed twice.
- **Tickets:** a separate `sidekick_tickets` table and admin page with numbering `PBS-YYYY-NNNN`. The existing
  `modules/support` tickets serve merchants' buyers, a different audience, and stay untouched.
- **Thread visibility:** threads are private to the user who started them (RLS on `created_by`). PostBus admins see
  only threads attached to a ticket.
- **Help content:** the plan includes drafting the four help files from the codebase. Shipping is blocked until the
  PostBus team has reviewed them.

## Left to the builder
- How the loop is split between `agent-core` and `sidekick`, plus file layout, component structure and styling
  (follow existing dashboard UI: `components/ui`, `PageHeader`, and the Sheet pattern).
- System-prompt wording, the per-page suggested prompts, and the `navigate` route whitelist.
- Polling vs. refetch-on-focus for admin replies (no realtime needed in v1).
- Rate limiting per user (reuse existing limiter patterns).
- Test strategy: unit tests per tool with org-isolation cases, the confirm-flow state machine, and the RLS pg test,
  matching the `*.pg.test.ts` conventions.
