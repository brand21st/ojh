# Instagram Campaigns and Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sellers run named comment-to-DM campaigns on chosen posts and reels, and see which ones bring orders.

**Architecture:** Campaigns replace Tasks 13 and 14 of `2026-12-25-instagram-automation.md` and start after that plan's Task 12. Each answered comment saves one "campaign send"; every Buy now link points back to it, so taps, orders and sales come from our own records. Instagram's own post numbers are saved once a day by the existing minute job.

**Tech Stack:** Next.js 16.3.8, Supabase Postgres, Zod, React Query, Recharts, Vitest, PGlite.

**Spec:** `docs/superpowers/specs/2026-12-25-instagram-campaigns-design.md`, which adds to `2026-12-25-instagram-automation-design.md`.

## Global Constraints

- All Global Constraints of `2026-12-25-instagram-automation.md` apply: work in `C:/pb-instagram`, no hosted database, no deploy or push without the user's yes, only `client.ts` calls Meta, every table service-role only, every query filters by `organization_id`, no emojis.
- Limits: 50 posts, 20 words, 3 products, message 300 characters, 5 public replies of 150 characters, 20 open campaigns, DM 1000 bytes.
- One DM per person per post in 24 hours, across campaigns. Nothing for comments older than 7 days or made before launch.
- A campaign DM uses no free reply and no credit.
- Days and months are India time. Money is in rupees, from the database.
- Missing Instagram numbers are `null` and shown as "Not available yet" or "Not shared", never 0.
- Permissions: `GET instagram/campaigns*`, `GET instagram/analytics*` need `instagram.chat`; all changes and `GET instagram/media` need `integrations.manage`.
- Scope added: `instagram_business_manage_insights`. It is optional for the seller.

## Review Focus

1. A popular reel hits Meta's limit: replies wait and go out later; none is lost or doubled. (Task 4)
2. A post is deleted during a campaign: the campaign keeps running for its other posts and its past numbers stay. (Task 6)
3. An order is cancelled after being counted: it leaves orders, sales and "Ordered". (Task 7)
4. A comment at 11:50 pm or 12:10 am India time lands on the right day. (Task 7)
5. The seller edits the words or products while comments are being answered: no error, and old sends keep their numbers. (Task 3)

---

### Task 1: Tables, permission and the insights scope

**Files:** Create `supabase/migrations/20261227100000_instagram_campaigns.sql`; Modify `modules/instagram/client.ts` (`SCOPES`), `modules/instagram/connection.ts`, `lib/api/v1-permissions.ts`; Test `modules/instagram/campaigns-migration.pg.test.ts`, `modules/instagram/connection.pg.test.ts`

**Interfaces — Produces:**
- `instagram_campaigns`: `id, organization_id, name (1-80), all_posts bool, post_ids text[], words text[], product_mode 'pick'|'ai', product_ids uuid[], message, public_replies text[], launched_at, starts_at, ends_at, paused_at, archived_at, created_by, created_at, updated_at`
- `instagram_campaign_sends`: `id, organization_id, campaign_id, media_id, comment_id, person_id (nullable), chat_id (set null), state 'sending'|'sent'|'unknown'|'failed'|'no_products', answered_at, created_at`; unique `(organization_id, comment_id)`
- `instagram_posts`: primary key `(organization_id, media_id)`; `permalink, thumbnail_url, caption, is_reel, posted_at, missing_at, checked_at`
- `instagram_post_numbers`: primary key `(organization_id, media_id, day)`; nullable `views, reach, likes, comments, saves, shares`
- `instagram_clicks.campaign_send_id` (set null, indexed); `instagram_connections.insights_allowed bool default false`
- `instagram_order_counts(p_org uuid, p_order uuid) returns boolean`: the counting rule from the first plan's Task 9 (already in 20261227093000_instagram_stats.sql); its stats function is replaced to call it

- [ ] **Step 1: Write failing tests**

```ts
it("gives anon and authenticated no access to the new tables", ...)
it("refuses a second send row for one comment", ...)
it("keeps sends and their clicks when a chat is deleted", ...)
it("deletes everything with the workspace", ...)
it("gives the same instagramStats result as before", ...)       // re-run clicks.pg.test.ts
it("connects without the insights permission and saves insights_allowed false", ...)
it("still refuses when messages or comments was unticked", ...)
```

- [ ] **Step 2:** Run `npx vitest run modules/instagram`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. Copy the revoke, grant and row-security style of `20261227090000_instagram_automation.sql`. Index every foreign key.
- [ ] **Step 4:** Run. Expected: PASS. **Step 5:** Commit `Add Instagram campaign tables`.

### Task 2: Posts, public replies and post numbers in the client

**Files:** Modify `modules/instagram/client.ts`; Test `modules/instagram/client.test.ts`

**Interfaces — Produces:**
- `type Post = { id: string; permalink: string | null; thumbnailUrl: string | null; caption: string | null; isReel: boolean; postedAt: string | null }`
- `listPosts(token, igUserId, after?: string): Promise<{ posts: Post[]; next: string | null }>`, 24 a page, stories left out
- `getPost(token, mediaId): Promise<Post | null>`: null when Meta says it does not exist
- `replyToComment(token, commentId, text): Promise<void>`
- `getPostNumbers(token, mediaId): Promise<PostNumbers>` where `PostNumbers = { views; reach; likes; comments; saves; shares }`, each `number | null`
- `sendText` also returns `recipientId: string | null`

- [ ] **Step 1: Write failing tests**

```ts
it("marks a post as a reel from its link", ...)                    // https://www.instagram.com/reel/abc/
it("works when Meta leaves out caption, media_url and thumbnail_url", ...)
it("uses thumbnail_url for video and media_url for an image", ...)
it("returns null, not 0, for a number Meta leaves out", ...)
it("returns the recipient id of a private reply", ...)
it("treats an unclear public reply as unknown", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Metrics requested: `views,reach,likes,comments,saved,shares`, which Meta lists for both posts and reels. A public reply is a send: never repeat an unclear one.
- [ ] **Step 4:** Run. Expected: PASS. **Step 5:** Commit `Read Instagram posts and their numbers`.

### Task 3: Campaigns: saving, status and matching

**Files:** Create `modules/instagram/campaigns.ts`; Test `modules/instagram/campaigns.test.ts`, `modules/instagram/campaigns.pg.test.ts`

**Interfaces — Produces:**
- `campaignSchema`: `{ name, posts: "all" | string[] (1-50), words: string[] (0-20), products: { mode: "pick"; ids: string[] (1-3) } | { mode: "ai" }, message (1-300), publicReplies: string[] (0-5, each 1-150), startsAt: string | null, endsAt: string | null }`
- `type CampaignStatus = "draft" | "scheduled" | "active" | "paused" | "ended" | "archived"`; `campaignStatus(row, now: Date): CampaignStatus`
- `saveCampaign(admin, orgId, userId, input, id?): Promise<Campaign>`, `launchCampaign`, `pauseCampaign`, `resumeCampaign`, `endCampaign`, `archiveCampaign`, `deleteDraft`: each `(admin, orgId, id): Promise<Campaign | void>`
- `pickCampaign(campaigns, comment: { mediaId: string; text: string; at: Date }): Campaign | null`
- `overlappingCampaigns(admin, orgId, input, exceptId?): Promise<{ id; name }[]>`

Status order: archived, draft (never launched), ended (`ends_at <= now`), paused, scheduled (`starts_at > now`), active.

- [ ] **Step 1: Write failing tests**

```ts
it.each([...])("works out status %s", ...)                          // all six, plus the exact end second
it("matches 'price' in 'Price?' but not in 'priceless'", ...)
it("matches Malayalam and Hindi words", ...)
it("prefers a named post, then matching words, then the latest launch", ...)
it("ignores comments made before launch, before the start, while paused or after the end", ...)
it("turns comments_on on at launch", ...)
it("refuses to launch with a disconnected account, an unpublished store or products of another workspace", ...)
it("refuses a 21st open campaign", ...)
it("refuses an end before the start", ...)
it("archives a campaign that has sends and refuses to delete it", ...)
it("keeps old sends unchanged when words and products are edited", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Status is worked out, never stored, so no job is needed to start or end a campaign. Match whole words with `\p{L}\p{M}\p{N}` boundaries, any case.
- [ ] **Step 4:** Run. Expected: PASS. **Step 5:** Commit `Add Instagram campaigns`.

### Task 4: Answer comments

**Files:** Create `modules/instagram/comments.ts`; Modify `modules/instagram/process.ts`, `modules/instagram/webhook.ts` (comment events gain `originalMediaId: string | null`); Test `modules/instagram/comments.pg.test.ts`

**Interfaces:**
- Consumes: Task 3 `pickCampaign`; `instagram_claim_rule_send(org, 'comment', person, media, 24)`; `searchProducts`, `createClick`; the first plan's automation check (switches, plan, connection)
- Produces: `handleComment(admin, conn, event): Promise<void>`; `campaignText(input: { message; products: { name; price; url }[] }): string`, at most 1000 bytes

- [ ] **Step 1: Write failing tests**

```ts
it("sends one DM with name, price and link, within 1000 bytes in Malayalam", ...)
it("sends once when Meta repeats the comment event", ...)
it("sends once per person per post in 24 hours across two campaigns", ...)
it("ignores the shop's own comments and replies to other people", ...)
it("does not DM for a comment older than 7 days", ...)
it("answers a comment on a boosted copy under the original post", ...)
it("marks a send left half-done by a crash as unknown and never repeats it", ...)
it("waits after a rate limit without using up an attempt, then sends once", ...)   // 6 limits in a row still sends
it("never repeats an unclear send and saves it as unknown", ...)
it("records no_products and sends nothing when no product is left", ...)
it("skips the public reply when the DM failed or is unknown", ...)
it("rotates public replies", ...)
it("sends to a person whose chat is paused and leaves it paused", ...)
it("does nothing when comments are off, the plan ended or the account is disconnected", ...)
it("uses no free reply and no credit", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Read the boosted-post fields on Meta's comments webhook page first. Implement in this order: match, claim person and post, save the send as `sending`, build links, DM, save the result, public reply. On `rate_limit`, set the connection's `send_after`, put the event back to `new` with `run_after = send_after`, subtract the attempt, delete the send row and release the person claim. A send row still `sending` when an event is retried means a crash mid-send: mark it `unknown` and stop. Create or find the chat from `recipientId`, falling back to the comment's `from.id`; it has no window until the person answers. AI mode makes one call that picks up to 3 ids from `searchProducts` results; other ids are dropped, and a post without a caption is saved as `no_products` with nothing sent.
- [ ] **Step 4:** Run. Expected: PASS. **Step 5:** Commit `Answer Instagram comments from campaigns`.

### Task 5: Trace answers, taps and orders to a campaign

**Files:** Modify `modules/instagram/products.ts` (`createClick`, `buildCards`), `modules/instagram/chats.ts` (`recordCustomerMessage`), the AI reply module from the first plan's Task 8; Test `modules/instagram/campaign-tracing.pg.test.ts`

**Interfaces — Produces:**
- `createClick(admin, { organizationId, chatId, productId, campaignSendId?: string | null })`
- `currentCampaignSend(admin, chatId, now): Promise<{ id: string; campaignId: string; mediaId: string; productIds: string[] } | null>`: the chat's newest `sent` or `unknown` send from the last 7 days

- [ ] **Step 1: Write failing tests**

```ts
it("marks answered_at once, on the first answer within 7 days", ...)
it("gives AI cards in that chat the campaign send", ...)
it("stops after 7 days", ...)
it("uses the newest campaign when a person joined two", ...)
it("gives the AI the campaign's products and caption as context", ...)
it("keeps context when the caption is missing", ...)
it("still answers after the campaign ended", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement; the caption is untrusted text, passed the same way as customer messages.
- [ ] **Step 4:** Run, plus all of `modules/instagram`. Expected: PASS. **Step 5:** Commit `Trace Instagram orders to campaigns`.

### Task 6: Save post details and Instagram's numbers

**Files:** Create `modules/instagram/posts.ts`; Modify `modules/instagram/sweep.ts`, `modules/instagram/privacy.ts`; Test `modules/instagram/posts.pg.test.ts`

**Interfaces — Produces:**
- `savePosts(admin, orgId, posts: Post[]): Promise<void>`
- `refreshPostNumbers(admin, now): Promise<number>`: posts of active campaigns and those ended in the last 7 days, plus posts with a send in the last 30 days; each at most once in 6 hours, 20 a run, only when `insights_allowed`

- [ ] **Step 1: Write failing tests**

```ts
it("keeps one row per post per India day, updated in place", ...)
it("does not replace a known number with null", ...)
it("marks a deleted post missing, keeps its numbers and carries on with the rest", ...)
it("skips accounts without the insights permission or needing reconnect", ...)
it("stops for one account after a rate limit and continues with others", ...)
it("removes person_id from sends after 180 days and keeps the counts", ...)
it("removes campaigns, sends, posts and numbers on a Meta deletion request", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement inside the sweep's 50-second limit, after events and replies.
- [ ] **Step 4:** Run. Expected: PASS. **Step 5:** Commit `Save Instagram post numbers daily`.

### Task 7: Analytics

**Files:** Create `supabase/migrations/20261227110000_instagram_analytics.sql`, `modules/instagram/analytics.ts`; Test `modules/instagram/analytics.pg.test.ts`

**Interfaces — Produces:**
- `type Funnel = { dmed: number; notConfirmed: number; answered: number; tapped: number; ordered: number; orders: number; sales: number }`
- `campaignList(admin, orgId): Promise<(CampaignSummary & Funnel)[]>`
- `campaignReport(admin, orgId, campaignId, range: { from: string; to: string } | null): Promise<{ funnel: Funnel; days: { day; dms; taps; orders }[]; posts: (Post & PostNumbers & Funnel)[]; products: { id; name; taps; orders; sales }[] } | null>`; `null` range is the whole campaign
- `accountReport(admin, orgId, days: 7 | 30 | 90): Promise<{ now: Totals; before: Totals; bySource: { campaigns: Totals; chats: Totals }; campaigns; posts; products; ai: { replies: number; handedOver: number } }>` where `Totals = { chats; taps; orders; sales }`
- `reportCsv(report): string`

- [ ] **Step 1: Write failing tests**

```ts
it("counts people, not messages, in each step", ...)
it("counts a tap without an answer, and never shows more ordered than tapped", ...)
it("drops a cancelled order from ordered, orders and sales", ...)
it("puts 18:20 UTC and 18:40 UTC on different India days", ...)
it("fills days with nothing with zeros", ...)
it("counts an order once when several links were tapped", ...)
it("adds campaigns and chats up to the total", ...)
it("matches instagramStats for the same 30 days", ...)
it("returns null for another workspace's campaign", ...)
it("escapes CSV cells that start with =, +, - or @", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with SQL functions, so no row lists are loaded into the server. Handed over means chats that entered `needs_you` in the period. Run `explain analyze` in PGlite with 50,000 clicks and add an index if a report takes over 300 ms.
- [ ] **Step 4:** Run. Expected: PASS. **Step 5:** Commit `Report Instagram campaign results`.

### Task 8: Campaign screens

**Files:** Create `components/instagram/{campaign-list,campaign-editor,post-picker,dm-preview}.tsx`; Modify `lib/api/v1/instagram.ts`, `lib/api/v1/dispatch.ts`, the Instagram page; Test `lib/api/v1/instagram.test.ts`, `components/instagram/campaign-editor.test.tsx`

**Interfaces — Produces API routes:** `GET|POST instagram/campaigns`, `GET|PATCH|DELETE instagram/campaigns/:id`, `POST instagram/campaigns/:id/{launch,pause,resume,end,archive}`, `GET instagram/media?after=`

- [ ] **Step 1: Write failing tests**

```ts
it("lets a chat member read campaigns but not change them", ...)
it("returns 404 for another workspace's campaign", ...)
it("returns 404 when Instagram is off for the workspace", ...)
it("offers AI choice only when every chosen post has a caption", ...)
it("warns about an overlapping campaign and about AI replies being off", ...)
it("shows the DM exactly as campaignText builds it", ...)
it("keeps what was typed when saving fails", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The launch button reads "Launch and turn on campaign replies" when they are off. A thumbnail that fails to load shows a plain tile with the post date. Say on the page that comments made before launch are not answered that the account must be public, and that DMs to people who do not follow the shop land in their message requests.
- [ ] **Step 4:** Run. Expected: PASS. Check empty, loading, error and long-text states at 1280 and 375 px, light and dark. **Step 5:** Commit `Add Instagram campaign screens`.

### Task 9: Analytics screens

**Files:** Create `components/instagram/{campaign-report,analytics,funnel}.tsx`; Modify `lib/api/v1/instagram.ts`, the Instagram page; Test `lib/api/v1/instagram.test.ts`, `components/instagram/funnel.test.tsx`

**Interfaces — Produces API routes:** `GET instagram/campaigns/:id/report?from=&to=`, `GET instagram/analytics?days=30`, `GET instagram/analytics/export?days=30` (CSV)

- [ ] **Step 1: Write failing tests**

```ts
it("shows 'Not shared' without the insights permission and 'Not available yet' for null", ...)
it("shows no percentage when the earlier step is 0", ...)
it("shows no change figure when the period before had nothing", ...)
it("refuses a range over 366 days", ...)
it("exports only this workspace's rows", ...)
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Load the `dataviz` skill first, then implement with the Recharts patterns already in the dashboard. Every number has a short definition from the spec's table on hover and tap. Show "Instagram's own numbers can be up to 48 hours late."
- [ ] **Step 4:** Run. Expected: PASS. Check at 1280 and 375 px, light and dark, with no data and with 90 days. **Step 5:** Commit `Add Instagram analytics screens`.

### Task 10: Review pack and full check

**Files:** Modify `docs/instagram-setup.md`, the privacy page text, `content/sidekick-help/integrations-and-whatsapp.md`

- [ ] **Step 1:** Write the Meta review text and recording steps for all four permissions; add post numbers to the privacy text.
- [ ] **Step 2:** Run all Instagram, storefront, credits, wallet and permission tests, lint, typecheck and `npm run build:verify`. Expected: no failure that `bf78dda` does not also have.
- [ ] **Step 3:** Commit `Prepare Instagram campaigns for Meta review`.
- [ ] **Step 4 (needs the user):** On the test account: launch a campaign on a reel → comment from another account → DM → answer → AI reply → Buy now → COD order → counted under that reel. Confirm whether captions and all six post numbers arrive. Then the user records and submits the Meta review.

## Self-review

- Every section of the campaign design has a task. The five Review Focus lines each have a test in the named task.
- `instagram_rules` stays for stories (stage 3, Tasks 15 and 16 of the first plan), which is otherwise unchanged.
- No change to stage 1 is needed: nothing is live before this plan ships, so no early order can miss its campaign.
