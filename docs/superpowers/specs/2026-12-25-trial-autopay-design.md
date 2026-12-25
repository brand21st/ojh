# Autopay for the trial and monthly plans

**Why:** customers pay by hand every month, so many trials and paid months end without a renewal.

**Decided by the owner (2026-12-25):** ask for autopay right after signup, with "Skip for now". Skipping keeps the 7 free days. "No card needed" on the site stays true.

## Approaches
1. **Skippable step after signup (chosen).** Keeps signups easy; fewer customers turn autopay on.
2. Required before the trial. More autopay, but breaks the "No card needed" promise.
3. Only at the first payment. Smallest change, misses the trial.

## Behaviour
- Razorpay Subscriptions, monthly plans only. Yearly stays a one-time payment.
- During a trial or a paid month, the first charge is set for the day that period ends (`start_at`). With no running period, the first month is charged at once.
- `autopay_*` columns on `subscriptions` hold the mandate. A trial stays a trial until Razorpay reports the first payment; only then is `razorpay_subscription_id` set. CRM "paid" counts therefore do not change when someone only approves autopay.
- Access continues for 3 days after the first charge date while Razorpay collects the payment.
- Turning autopay off cancels the Razorpay subscription at once and keeps access until the current period ends.
- A one-time payment, or an admin block or delete, also stops autopay, so nobody pays twice or pays for a closed account.
- Switch: `POSTBUS_AUTOPAY_ENABLED=true`. Off by default.

## Not included
- Yearly autopay, changing plan while autopay is on (turn off, then turn on for the other plan).
