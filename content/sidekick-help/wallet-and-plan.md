# Wallet and plan

> DRAFT — needs PostBus team review

PostBus has two separate things you pay for:

- **Your plan** (on **Billing**) decides whether you can book India Post shipments, and how many orders a month.
- **Your wallet** (on **Wallet**) is a prepaid balance for **WhatsApp messages and AI features only**. It does not pay for India Post bookings, and a wallet recharge does not raise your order limit.

Only the workspace **owner** can see Billing and recharge the wallet.

## Your plan and order limit

Open **Billing** (`/dashboard/billing`). The top cards show:

- **Current plan** and its status.
- **Usage**: "Orders used: X / Y" and "Remaining".
- **Next payment** (or **Trial ends** / **Period ended**) and the current period dates.

Booking is blocked when any of these is true. The message you see tells you which:

- "You have reached your monthly order limit…" (no orders left this period).
- "Your free Business Plan trial has expired…"
- "Your subscription is not active…"
- "This account is locked…" (contact support).

Which actions count as one "order used": Ask the PostBus team.

## Upgrade or renew your plan

1. Open **Billing** and scroll to **Pay for a plan**.
2. Pick **Monthly** or **Yearly · 20% OFF**.
3. Click the button on the plan you want: **Choose [plan]**, **Upgrade to Pro**, **Pay for [plan]** (during a trial) or **Renew [plan]** (after the period ended).
4. Pay with Razorpay. A one-time checkout covers the selected period.

Bookings that failed with a plan message stay **Failed**. Book them again after you pay. What happens to unused orders or price differences when you switch plans mid-period: Ask the PostBus team.

**Cancel subscription** keeps the plan active until the current period ends. **Resume subscription** undoes a cancel.

**Monthly payments** (when shown on Billing): click **Choose [plan]** on a monthly plan and approve it at Razorpay with UPI or a card. The plan then renews every month automatically. On a trial or a paid month, the first payment is taken when that period ends, then every month. Click **Stop monthly payments** on Billing to stop; the plan stays active until the current period ends. To change plan, stop monthly payments, then choose the other plan. Yearly plans are paid once.

New workspaces get a 7-day trial with every feature unlocked. No payment is taken during the trial. After signup you can choose a plan or click **Skip for now**; skipping keeps the full trial.

## Wallet: recharge

**Wallet** appears in the sidebar under Billing only when PostBus has turned the wallet on. If you don't see it, Billing shows an **AI Credits** section instead (**Buy AI Credits**).

1. Open **Wallet** (`/dashboard/wallet`) and click **Recharge wallet** (or **Recharge now** on the low-balance notice).
2. Pick an amount, or **Other** and type a whole rupee amount within the limits shown.
3. Check the summary: **You pay**, the **GST included**, and **Added to wallet**. GST is included in the price, so the amount added is the price minus GST.
4. Click **Pay ₹…** and finish in Razorpay Checkout. If payment fails, no money is added.

The **Transactions**, **Recharges**, **AI credits**, **Statement** and **Alerts** tabs show your history. Under **Alerts**, set up to five **Low-balance alerts** (whole rupees).

## When the wallet runs low or is on hold

- **Balance runs out:** WhatsApp notifications and AI checks pause until you recharge. Shipping, labels and tracking keep working.
- **Wallet on hold:** paid WhatsApp messages and AI features are paused. Contact PostBus support to restore it. Shipping, labels and tracking keep working.

Per-message and per-AI-use prices: Ask the PostBus team.
