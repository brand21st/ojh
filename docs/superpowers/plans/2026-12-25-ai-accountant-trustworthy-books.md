# AI Accountant Trustworthy Books Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Books that update daily, cover every parcel and state how complete they are, with an overview that answers profit, COD and GST first.

**Architecture:** Keep the double-entry ledger. Replace capped reads with paged reads, post in batches through one new database function, and run updates month by month in a self-continuing job. Add item-level costs keyed by Shopify variant, SKU or name. Rebuild the overview on top.

**Tech Stack:** Next.js 16, React 19, Supabase Postgres, zod, TanStack Query, Recharts, vitest, PGlite.

**Spec:** `docs/superpowers/specs/2026-12-25-ai-accountant-trustworthy-books-design.md`

## Global Constraints

- Work in a new worktree `C:/pb-accountant` on `feat/ai-accountant-books`, cut from the commit live in Coolify at start (check it; `912d34d` was the newest release branch on 2026-12-25). Copy in the spec and plan and commit them first. Run its own `npm ci`; C: had 20 GB free.
- Read the matching guide in `node_modules/next/dist/docs/` before changing a route or client component.
- Never create, copy or load `.env.local` (it is production). No push, live migration, scheduled task or deploy without the user's yes.
- One migration: `supabase/migrations/20261228090000_ai_accountant_item_costs.sql`. Additive only. Check no other branch uses that number. No new dependency.
- Money is integer paise. Dates are IST `YYYY-MM-DD`.
- Posted entries are never edited; corrections are new entries.
- Every service-role query filters by `organization_id`, taken from `TenantContext` or the job, never from the request body.
- Every Supabase read checks `error` and throws. Never assume more than 1,000 rows come back.
- Seller-facing words: "Update", not "sync"; "costs missing", not "incomplete"; never "autopay".
- Never log customer details or question text.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. A seller with 3,134 parcels in 35 days: every one is in the books. (Tasks 1, 4)
2. A cost typed as 500 instead of 50, then fixed: past profit is corrected in its own month, and saving again changes nothing. (Task 3)
3. "Update now" pressed twice, or a cost saved while an update runs: no double entries, and the new cost is not missed. (Task 5)
4. The database fails halfway: the page keeps the old "updated" time and shows that the update failed. (Tasks 4, 5)
5. Two items with the same name but different variants, or the same name in different letter case: variants stay separate, case does not split them. (Task 2)

## File Map

| File | Responsibility |
|---|---|
| `lib/supabase/fetch-all.ts` (new) | Paged reads and chunked `in` reads that throw on error |
| migration (new) | Item tables, batch posting, coverage, sold items, COD by age |
| `modules/ai-accountant/items.ts` (new) | Item key, cost lookup, list and save |
| `modules/ai-accountant/ledger/collect.ts` (new) | Reads source rows and builds entries; split out of `post.ts` (525 lines) |
| `modules/ai-accountant/ledger/post.ts` | Posting, manual entries, reversals |
| `modules/ai-accountant/ledger/update-job.ts` (new) | Month-by-month job, queueing, state |
| `modules/ai-accountant/cod/outstanding.ts` (new) | COD by age |
| `app/(site)/dashboard/ai-accountant/products/page.tsx` (new) | Costs, HSN and GST rate |
| `components/ai-accountant/overview/*` (new) | Answer cards, to-do list, profit breakdown |

---

### Task 1: Reads that return every row

**Files:** Create `lib/supabase/fetch-all.ts`, `lib/supabase/fetch-all.test.ts`

**Interfaces — Produces:**
- `fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, pageSize = 1000): Promise<T[]>`
- `fetchAllIn<T>(ids: string[], page: (ids: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, chunk = 200): Promise<T[]>`

Callers must order by a unique column (`id`) last, or pages can overlap.

- [ ] **Step 1: Failing tests**, using an array-backed page function that never returns more than 1,000 rows:

```ts
expect(await fetchAll(pageOver(rows(2500)))).toHaveLength(2500);
expect(await fetchAll(pageOver(rows(1000)))).toHaveLength(1000);
await expect(fetchAll(async () => ({ data: null, error: { message: "boom" } }))).rejects.toThrow("boom");
expect(await fetchAllIn([], spy)).toEqual([]);            // spy is not called
expect(await fetchAllIn(ids(450), pageWith3RowsPerId)).toHaveLength(1350);
```

- [ ] **Step 2:** `npx vitest run lib/supabase/fetch-all.test.ts` → FAIL, module not found
- [ ] **Step 3:** Implement. Stop when a page is shorter than `pageSize`. Dedupe `ids` before chunking.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `Read every row when a table has more than 1,000.`

### Task 2: Database pieces

**Files:** Create the migration and `modules/ai-accountant/item-costs.pg.test.ts` (reuse the PGlite setup from `ledger/ledger.pg.test.ts`; extend its stub `orders`, `shipments` and add `order_line_items`)

**Interfaces — Produces:**

Tables, with RLS on, member `select` through `is_org_member`, no client writes:
- `accounting_items (organization_id, item_key text, title text not null, variant text, sku text, hsn_sac text, rate_bps int check 0..4000, updated_at, primary key (organization_id, item_key))`
- `accounting_item_costs (organization_id, item_key, effective_from date, unit_cost_paise bigint check > 0, created_by, created_at, primary key (organization_id, item_key, effective_from))`
- `accounting_settings` gains `update_state jsonb not null default '{}'`

Functions, `security definer`, `set search_path = public`, execute for `service_role` only:
- `accounting_item_key(p_variant_id text, p_sku text, p_title text, p_variant text) returns text`, immutable. First that exists: `v:<variant id>`, `s:<lower(trim(sku))>`, `t:<lower(trim(title))>|<lower(trim(coalesce(variant,'')))>`
- `accounting_post_entries(p_org uuid, p_entries jsonb) returns table (idx int, entry_id uuid, error text)`. Input `[{ entry, lines }]`. Calls `accounting_post_entry` for each inside its own exception block, so one bad entry does not lose the batch
- `accounting_sold_items(p_org uuid, p_since date) returns table (item_key, title, variant, sku, orders int, quantity int, last_sold date, hsn_sac, rate_bps, unit_cost_paise)`. Orders with a booked shipment; newest title wins; ordered by `orders desc, item_key`
- `accounting_cost_coverage(p_org uuid, p_from date, p_to date) returns table (orders int, costed int)`. Counts `order/sale` entries in the range without an `rto` entry, and how many also have a `cogs` entry
- `accounting_cod_outstanding(p_org uuid, p_today date) returns table (bucket text, parcels int, amount_paise bigint)`. Buckets `0-15`, `16-30`, `30+` by days since `booked_at` in IST. Booked COD shipments with `cod_amount > 0`, excluding RTO, cancelled, failed and any with a `RECONCILED` or `WRITTEN_OFF` reconciliation. Respects `books_start_date`

`accounting_post_entry` checks balance with a deferred trigger, so one unbalanced entry would fail the whole batch at commit. `accounting_post_entries` must run `set constraints all immediate` at the end of each exception block, so the check happens there, and `set constraints all deferred` before the next entry, or its first line would fail on its own.

- [ ] **Step 1: Failing tests**, named:
  - `keeps variants apart and ignores letter case`: `("", "", " Blue Tee ", "M")` equals `("", "", "blue tee", "m")` and differs from variant `"L"`; variant id wins over SKU
  - `posts the good entries when one is unbalanced`: 3 entries with the second unbalanced → 2 ids, 1 error, and 2 entries stored
  - `posting the same batch twice adds nothing`
  - `coverage ignores returned orders`: 3 sales, 1 returned, 1 costed → `{ orders: 2, costed: 1 }`
  - `groups COD by age and leaves out paid and returned parcels`: days 15, 16, 30 and 31 fall in `0-15`, `16-30`, `16-30`, `30+`
  - `another workspace sees nothing`, for both tables and each function
- [ ] **Step 2:** `npx vitest run modules/ai-accountant/item-costs.pg.test.ts` → FAIL
- [ ] **Step 3:** Write the migration
- [ ] **Step 4:** Same command, and `npx vitest run modules/ai-accountant/ledger/ledger.pg.test.ts` → both PASS
- [ ] **Step 5:** Commit `Add item costs, batch posting and COD ageing to the accounting database.`

### Task 3: Costs by item

**Files:** Create `modules/ai-accountant/items.ts`, `modules/ai-accountant/items.test.ts`. Modify `ledger/posting-rules.ts` and its test, `profit.ts`

**Interfaces — Consumes:** Task 1 and Task 2. **Produces:**

```ts
type ItemLine = { variantId: string | null; sku: string | null; title: string; variant: string | null; quantity: number };
itemKey(line: Omit<ItemLine, "quantity">): string            // same rule as accounting_item_key
type CostBook = Map<string, Array<{ effectiveFrom: string; unitCostPaise: number }>>  // ascending
unitCostOn(book: CostBook, key: string, date: string): number | null
orderCogsPaise(lines: ItemLine[], book: CostBook, date: string): number | null        // replaces the SKU version
cogsFixEntry(input: { orderId; orderNumber; entryDate; postedPaise; expectedPaise; fixNumber: number }): PostingEntry | null
loadCostBook(supabase, organizationId): Promise<CostBook>
listSoldItems(supabase, organizationId, today: string): Promise<{ items: SoldItem[]; missingCost: number; missingRate: number }>
saveItems(supabase, organizationId, raw: unknown, userId: string): Promise<{ saved: number }>
saveItemsSchema // { items: [{ itemKey, title, variant?, sku?, unitCostPaise?, hsnSac?, rateBps? }] (1..500), appliesFrom: "today" | "start" }
```

Rules:
- `START_DATE = "2000-01-01"`. An item's first cost always saves with `START_DATE`. With `"today"`, later costs save from the IST date. With `"start"`, delete the item's cost rows and save one at `START_DATE`.
- `unitCostOn` returns the latest cost with `effectiveFrom <= date`.
- `cogsFixEntry` returns `null` when the amounts match. Otherwise it posts the difference between `cogs` and `inventory`, with `sourceEvent` `cogs_fix_<fixNumber>`, dated to the booking day.
- `saveItems` writes an audit row and queues an update (Task 5 adds that call).
- `product_costs` and `product_tax_profiles` are empty on live. Stop reading and writing them; leave the tables.

- [ ] **Step 1: Failing tests:** `first cost covers past orders`; `a cost from today leaves earlier orders alone`; `any item without a cost gives null`; `fix entry for 50000 posted and 5000 expected credits COGS 45000`; `fix entry is null when amounts match`; `rejects a zero cost`; and one shared table of inputs asserting `itemKey` equals the SQL function (add it to the PGlite test)
- [ ] **Step 2:** `npx vitest run modules/ai-accountant/items.test.ts modules/ai-accountant/ledger/posting-rules.test.ts` → FAIL
- [ ] **Step 3:** Implement. Move `orderContribution` in `profit.ts` to `loadCostBook`
- [ ] **Step 4:** Same command plus the PGlite test → PASS
- [ ] **Step 5:** Commit `Work out product cost by variant, SKU or name.`

### Task 4: Complete ledger entries

**Files:** Create `ledger/collect.ts`, `ledger/collect.test.ts`. Modify `ledger/post.ts`, `ledger/posting-rules.ts`

**Interfaces — Consumes:** Tasks 1 to 3. **Produces:**

```ts
collectEntries(supabase, organizationId, ctx: BooksContext, period: { from: string; to: string }): Promise<{ entries: PostingEntry[]; failed: number }>
returnFromPosted(sale: { orderId: string; orderNumber: string; lines: PostingLine[] }, entryDate: string): PostingEntry
postEntries(supabase, organizationId, entries: PostingEntry[]): Promise<{ posted: number; failed: number }>   // batches of 200
syncLedger(supabase, organizationId, period): Promise<SyncResult>   // same signature; no longer stamps last_synced_at
```

Rules:
- All reads use `fetchAll` or `fetchAllIn`. `SYNC_BATCH` is removed.
- Returns: shipments with status `RTO` and `rto_initiated_at` in the period, whatever the booking date. Dated to `rto_initiated_at` in IST. Lines mirror the posted `order/sale` entry, with `sales` and `shipping_income` going to `sales_returns`. If the sale is not in the books, skip it. Stock returns at the net cost posted for that order.
- Sales post before returns, so a parcel booked and returned in the same period works.
- For orders already costed, compare posted cost (`cogs` plus every `cogs_fix_n`) with the expected cost and add a fix entry when they differ. Skip returned orders.
- Existing entries (`order/rto` dated to the booking day) stay. The unique source key prevents a second one.

- [ ] **Step 1: Failing tests** with a small in-memory Supabase stand-in that caps every read at 1,000 rows:
  - `posts all 3,134 parcels in a period`
  - `a parcel booked 60 days ago and returned today reverses today`
  - `the return mirrors the tax that was posted, even after the default rate changed`
  - `running twice posts nothing new`
  - `a corrected cost posts one fix, and the next run posts none`
  - `a read error throws`
- [ ] **Step 2:** `npx vitest run modules/ai-accountant/ledger/collect.test.ts` → FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** `npx vitest run modules/ai-accountant` → PASS
- [ ] **Step 5:** Commit `Post every parcel, late return and corrected cost to the books.`

### Task 5: Updates that run by themselves

**Files:** Create `ledger/update-job.ts`, `ledger/update-job.test.ts`. Modify `ledger/schedule.ts`, `workers/processor.ts` (`accounting-rebuild` branch), `lib/api/v1/ai-accountant/books.ts`, `status.ts`, `settings.ts`

**Interfaces — Produces:**

```ts
type UpdateState = {
  state: "idle" | "queued" | "running" | "failed";
  startedAt?: string; through?: string;               // last month finished
  posted?: number; failed?: number;
  gst?: { month: string; payablePaise: number; ordersMissingRate: number } | null;
};
runLedgerUpdate(supabase, job: { organizationId: string; from: string; to: string }, now?: () => number): Promise<{ next: { from: string; to: string } | null }>
queueLedgerUpdate(supabase, organizationId, input?: { from?: string; userId?: string }): Promise<{ queued: boolean }>
```

Rules:
- Work one calendar month at a time, oldest first. After each month, if more than 200 seconds have passed and months remain, queue a new job from the next month and finish.
- Only the last part sets `last_synced_at`, `state: "idle"` and the current month's GST estimate from `computeGstReturn`. An error sets `state: "failed"`, leaves `last_synced_at` alone and rethrows so the job retries.
- `from` for a manual update, or after saving items or settings, is `books_start_date`, else the start of the financial year. The daily job keeps its 35-day window, except a workspace that has never finished an update gets the full range.
- `queueLedgerUpdate` returns `{ queued: false }` only when that workspace has a waiting (`PENDING`, `QUEUED`, `RETRYING`) job with the same or an earlier `from`. A running job does not count, because it may already be past the month a new cost affects. Overlapping runs are safe: every entry has a unique source key.
- A job continuing itself calls `createBackgroundJob` directly, not `queueLedgerUpdate`.
- `POST ai-accountant/ledger/sync` now queues and returns `{ queued }`. `GET ai-accountant/status` adds `update: UpdateState`.
- `enqueueDueLedgerSyncJobs` pages its reads and checks errors.

- [ ] **Step 1: Failing tests:** `a full year continues in a second job when time runs out` (fake clock); `a failure keeps the old updated time`; `pressing update twice queues one job`; `the first ever update covers the financial year`; `saving costs queues an update, even while one is running`
- [ ] **Step 2:** `npx vitest run modules/ai-accountant/ledger/update-job.test.ts` → FAIL
- [ ] **Step 3:** Implement, and call `queueLedgerUpdate` from `saveItems` and `saveAccountingSettings`
- [ ] **Step 4:** Same command, plus `npx vitest run lib/api/v1/ai-accountant.test.ts lib/jobs` → PASS
- [ ] **Step 5:** Commit `Update the books month by month in the background.`

### Task 6: GST, COD and honest totals

**Files:** Create `cod/outstanding.ts`. Modify `gst-service.ts`, `cod/ingest.ts`, `reports/service.ts`, `reports/statements.ts`, `overview.ts`, `status.ts`, `assistant/tools.ts`, `assistant/run.ts` and their tests

**Interfaces — Produces:**

```ts
codOutstanding(supabase, organizationId, today: string): Promise<{ totalPaise: number; parcels: number; over30Paise: number; buckets: Array<{ bucket: "0-15" | "16-30" | "30+"; parcels: number; amountPaise: number }> }>
type CostCoverage = { orders: number; costed: number };
buildProfitAndLoss(rows: AccountTotal[], coverage?: CostCoverage)      // completeness and notes come from coverage
loadOverview(...): { period; pnl: { revenuePaise; productCostPaise; postagePaise; codFeesPaise; otherCostPaise; netProfitPaise; coverage: CostCoverage; completeness; notes }; cod: Awaited<ReturnType<typeof codOutstanding>> & { needsReview: number }; gst: { registered: boolean | null; payablePaise: number | null; ordersMissingRate: number }; todo: { itemsMissingCost: number; ordersCovered: number; itemsMissingRate: number } }
```

Rules:
- `completeness` is `ACTUAL` only when `costed === orders`. Note text: `Product costs are missing for {orders − costed} of {orders} orders, so your real profit is lower.`
- GST drafts page every read, take the rate from `accounting_items`, then the default, and date returns by `rto_initiated_at`, falling back to `updated_at` only when it is null.
- Counting uses `count: "exact", head: true`, never the length of a capped list.
- A COD report stored with 0 rows is replaced when the same file is uploaded again. Reports with rows still count as duplicates.
- Assistant: `get_books_status` returns the new overview, `get_cod_status` adds `outstanding`. Add to the prompt: `COD outstanding means not matched to an uploaded India Post payment report; it may already be in the bank.`

- [ ] **Step 1: Failing tests:** `one costed order out of three is not complete`; `the note names the missing count`; `a return is reported in the month it came back`; `item rate wins over the default rate`; `a report read as empty can be uploaded again`; `COD totals add up across age groups`
- [ ] **Step 2:** `npx vitest run modules/ai-accountant` → the new tests FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `Show how complete profit, COD and GST figures are.`

### Task 7: Products & costs page

**Files:** Create `app/(site)/dashboard/ai-accountant/products/page.tsx`, `components/ai-accountant/item-cost-table.tsx`, `components/ai-accountant/item-cost-table.test.tsx`, `lib/api/v1/ai-accountant/items.ts`. Modify `lib/api/v1/ai-accountant.ts`, `books.ts`, `gst.ts`, `components/ai-accountant/features.ts`, `gst/page.tsx`

**Interfaces — Produces:** `GET ai-accountant/items` → `listSoldItems`. `POST ai-accountant/items` → `saveItems`. The existing permission rule already covers both (read and write).

Behaviour:
- New tab "Products & costs" first in the Books group. Remove the products card from the GST page and link here instead. Remove the `tax-profiles` and `product-costs` routes.
- Columns: Product (name, variant, SKU if any), Orders in 90 days, Cost each (₹), GST rate, HSN. Filter "Missing cost" is on when any are missing. Search by name.
- One "Save changes" button for all edited rows, with an unsaved count. Enter moves to the next cost box.
- "Same cost for all variants" fills the other variants of the same name.
- Changing a cost that already exists asks once per save: `From today` (default) or `Fix past orders too`.
- Paste from Excel: `name or SKU, cost, GST %, HSN`. Show a preview with unmatched lines before saving. A name that matches several variants applies to all of them.
- After saving: `Saved. Your books are updating.`
- Read-only add-on: inputs disabled. Phone width 375: each row becomes a card with the cost box visible.

- [ ] **Step 1: Failing component tests:** `saves only edited rows`; `asks how to apply a changed cost, not a first cost`; `same cost fills only the same product's variants`; `paste shows lines it could not match`; `keeps edits when saving fails`
- [ ] **Step 2:** `npx vitest run components/ai-accountant` → FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Same command plus `npx vitest run lib/api` → PASS
- [ ] **Step 5:** Commit `Add a page to enter product costs without SKUs.`

### Task 8: The new overview

**Files:** Create `components/ai-accountant/overview/answer-cards.tsx`, `todo-list.tsx`, `profit-breakdown.tsx`, `overview.test.tsx`. Modify `app/(site)/dashboard/ai-accountant/page.tsx`, `components/ai-accountant/shell.tsx`, `features.ts`, `cod/page.tsx`

Behaviour, following the sketch in the spec:
- Three cards: **Profit so far**, **COD still with India Post**, **Keep aside for GST**. Each shows one amount, one plain line on completeness, and one link when something is needed. COD line: `Not matched to a payment report yet`.
- GST card when registration is unknown: `Tell us if you have a GSTIN`, linking to settings, with no amount.
- To-do list, biggest effect first: failed update, GST registration, costs missing, COD to review, GST rates missing. Hide it when empty. This replaces the setup card and the tool grid.
- Profit breakdown: Sales, Product cost, Postage, COD fees, Other costs, Profit. Below it: `Ads, rent and salaries count only after you add them in Expenses.`
- Update line: `Updated {time}` / `Updating your books…` (poll status every 5 seconds while queued or running) / `Last update failed. Figures are from {date}.` with **Try again**.
- First visit, never updated: queue an update once and show `Bringing in your orders`, not zeros. Skip this for a read-only add-on.
- Keep the year chart and "Ask your accountant". Load the chart after the cards. Check it against the `dataviz` skill, in light and dark.
- COD page: add the three age groups above the upload area.
- Replace "sync" wording in the shell, guide and ledger page.

- [ ] **Step 1: Failing component tests:** `shows missing cost count beside profit`; `never shows a GST amount before registration is known`; `shows the old date after a failed update`; `queues the first update once`; `hides the to-do list when nothing is left`
- [ ] **Step 2:** `npx vitest run components/ai-accountant` → FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `Lead the AI Accountant with profit, COD and GST.`

### Task 9: Check it for real, then release

**Files:** Create `scripts/seed-accountant-demo.mts` (local database only; refuses any URL that is not localhost or 127.0.0.1). Modify `infra/HOSTINGER.md`

- [ ] **Step 1:** In parallel: `npx vitest run modules/ai-accountant components/ai-accountant lib/api lib/jobs lib/supabase`, `npx eslint modules/ai-accountant components/ai-accountant "app/(site)/dashboard/ai-accountant"`, `npm run typecheck`. Compare failures with the known baseline list; there must be no new ones
- [ ] **Step 2:** Seed 3,200 parcels over 90 days on local Supabase, with late returns and mixed SKUs. Run the update. The number of `order/sale` entries must equal the booked orders with a total above zero, and the trial balance must balance. Record how long it took. If Docker is unavailable, say this was not checked
- [ ] **Step 3:** In the browser at 1440 and 375 wide, light and dark: enter costs, watch profit change, fix one wrong cost, upload a COD file, open every tab
- [ ] **Step 4:** Whole-branch review and fixes
- [ ] **Step 5: Ask the user, then** in this order: apply the migration to live; deploy a release branch cut from the commit live at that moment; add the Coolify task `postbus-accounting-drain`, every minute, timeout 300, `JOB_TYPES=accounting-rebuild,gst-draft node scripts/drain-jobs.mjs`. Document it in `infra/HOSTINGER.md`
- [ ] **Step 6:** Read-only check on live: the active workspace has a new `last_synced_at`, its state is `idle`, and sale entries match its booked orders
- [ ] **Step 7:** Commit `Document the accounting task and add a demo seed.`

## Waiting on the user

A real India Post COD payment report (the seller's copy, not committed to the public repository). When it arrives: add an anonymised fixture to `cod/parse.test.ts`, make it pass, and release separately.
