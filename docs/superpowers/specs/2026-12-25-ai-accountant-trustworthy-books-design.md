# AI Accountant: books a seller can trust

Status: **approved 25 Dec 2026** with the plan. The seller and goal were Claude's proposal, accepted with it.

## Intent (assumed)

A D2C owner who ships 100 to 3,000 parcels a month with India Post, much of it COD, opens this page to answer three things:

1. Did I actually make money this month?
2. Has India Post paid me all my COD?
3. How much GST should I keep aside?

Today they use a spreadsheet, or wait for their CA. The CA is the second user, through GST drafts and exports.

## What is wrong today (live data, 25 Dec 2026)

| Finding | Evidence |
|---|---|
| The daily update never runs | No live Coolify task includes `accounting-rebuild`. The one active workspace last updated on 26 Oct, by hand |
| Large sellers get part of their books | Reads ask for up to 2,000 rows but Supabase returns at most 1,000. 4 sellers booked more in 35 days (highest 3,134). Read errors are ignored and the update is still marked done |
| Profit cannot be worked out | Costs match by SKU only. Of 14,146 recently shipped items, 38% have a SKU, 10% a PostBus product, 82% a Shopify variant, and all have a name. No costs saved |
| Profit can claim to be verified when it is not | One costed order marks the whole month as verified |
| Late returns still count as income | Returns are only found for parcels booked in the last 35 days, and are dated to the booking day |
| GST returns land in the wrong month | They use `updated_at`, which moves whenever the row changes |
| The one COD report uploaded gave no rows | `NEEDS_REVIEW` with 0 rows. Uploading the same file again is refused as a duplicate, so it cannot be retried |

The median seller sells about 15 different items (highest 636), so entering costs by item is realistic.

## Goals

- Books update daily without anyone pressing a button, and cover every booked parcel at any volume.
- A seller can enter costs for everything they sell on one page, SKU or not.
- Every figure says how complete it is, in plain words.
- The overview answers the three questions first.

## Non-goals

- Filing GST, or legal and tax advice.
- Settling prepaid gateway payouts and India Post postage bills against the bank. Both remain open balances. This is the best next stage.
- Reversing parcels cancelled after booking (none exist in live data today).
- Re-dating or re-taxing entries already posted when a GST rate changes later. The GST page always recalculates.
- Price, checkout, trial or preview changes. Four sellers stopped at payment; that is separate work.

Anti-goal: a confident number that is wrong. When something is missing, say so beside the number.

## Approaches

1. **Repair the books, then rebuild the overview around three answers (chosen).** Keeps the double-entry ledger, reports, exports and assistant, which are sound and tested.
2. **New look only.** Fastest, but presents wrong numbers better.
3. **Drop the ledger and calculate profit live from orders.** Simpler, but loses the balance sheet, Tally export and locked history that a CA needs.

## Design

**Updating.** The job works one calendar month at a time and re-queues itself for the next, so a full year never hits the 300-second limit. Entries post in batches of 200. "Update now" queues the same job and the page shows progress. Any read error fails the job and the last-updated time does not move.

**Item costs.** A new **Products & costs** section lists everything shipped in the last 90 days, most-shipped first, with cost, HSN and GST rate. An item is identified by Shopify variant, else SKU, else name plus variant. The first cost entered covers all past orders. A later change asks: "From today" or "Fix past orders too". Fixing posts a small correction entry in the original month, because posted entries are never edited.

**Returns.** Found by return date, whatever the booking date. The reversal mirrors the sale that was actually posted.

**COD.** Shows money still with India Post, by days since booking: 0–15, 16–30, over 30. It means "not matched to a payment report", and says so.

**GST.** Drafts read item rates first, then the default rate. The overview shows the estimate from the last update.

**Overview.**

```
December 2026                          Updated today, 6:10 am  [Update now]
┌ Profit so far ──────┐ ┌ COD still with India Post ┐ ┌ Keep aside for GST ┐
│ ₹84,210             │ │ ₹2,31,400                 │ │ ₹18,650            │
│ Costs missing for   │ │ ₹41,200 is over 30 days   │ │ 12 orders have no  │
│ 412 of 1,203 orders │ │ Upload payment report →   │ │ GST rate →         │
└─────────────────────┘ └───────────────────────────┘ └────────────────────┘
To do
  Add costs for 6 products (covers 398 orders)                      Add costs
  9 COD payments are short or don't match                              Review
How December's profit is made up
  Sales 4,12,000 − Product cost 1,90,000 − Postage 98,000 − COD fees … = 84,210
This financial year  [monthly chart]           Ask your accountant  [3 questions]
```

The card grid of tools goes; the tab bar already links to each one.

**Assistant.** Its tools return cost coverage and COD by age, so its answers carry the same warnings as the page.

## Needs from the user

- Approval to apply one migration to the live database, add one scheduled task and deploy.
- A real India Post COD payment report. The reader has never succeeded on one, and guessing the layout would not be honest. The rest does not wait for it.
