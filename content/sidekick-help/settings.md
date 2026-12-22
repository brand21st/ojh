# Settings

> DRAFT — needs PostBus team review
> Covers: sender address, change label address, upload logo, sender phone number, change password, email alerts, notifications, default parcel weight, default dimensions, shipping defaults, policies, return policy, WhatsApp policy answers, settings tabs

Open [Settings](/dashboard/settings) from the sidebar. Every member can open it, but most tabs can only be saved by owners and admins. The tabs are **Organization**, **Team**, **Roles**, **Security**, **Notifications**, **Printing**, **Shipping** and **Policies**. Team and Roles are covered in the "Team members and roles" help page.

## Organization (sender details on labels)

Link: [Settings → Organization](/dashboard/settings). Owners and admins can edit it. For everyone else the fields are greyed out.

These details print as the **sender** on India Post shipping labels.

1. Fill in **Name**, **Phone number**, **Address line 1**, **Address line 2**, **City**, **State** and **Pincode**.
   - **Phone number** is the India Post sender mobile, not the customer's phone. It must be 10 digits starting with 6, 7, 8 or 9.
   - **Pincode** is 6 digits.
2. Under **Logo**, click **Upload** (or **Change**) and pick a PNG, JPEG or WebP image. Click **Delete** to remove the logo.
3. Click **Save organization**.

New labels use the new details. Whether labels you already printed change: Ask the PostBus team.

## Security (your password)

Link: [Settings → Security](/dashboard/settings). Any member can change their own password here.

1. Type a **New password** (at least 8 characters).
2. Click **Update password**.

## Notifications

Link: [Settings → Notifications](/dashboard/settings). This sets how the workspace alerts you about booking and job failures.

1. Tick or untick **Email alerts** and **In-app notifications**.
2. Click **Save preferences**.

Owners and admins can save this. Other members get an error when they save.

## Printing

Link: [Settings → Printing](/dashboard/settings?tab=printing). Printer devices and print settings for labels. Changing them needs the **Automation & printing** feature (owners, admins and managers by default).

## Shipping (default parcel size and weight)

Link: [Settings → Shipping](/dashboard/settings?tab=shipping). Owners and admins can edit it.

The **India Post defaults** card is used when an order has no parcel size or weight.

1. Enter **Length (cm)**, **Width (cm)**, **Height (cm)** and **Weight (g)**.
2. Click **Save defaults**.

Limits: length 14–150 cm, width 9–150 cm, height 1–150 cm, weight 1–35,000 g.

- If an order has no size and these size fields are empty, booking needs a length, width and height.
- If the weight is empty, PostBus uses 100 g.

For India Post booking itself, see the "Setting up India Post and booking" help page.

## Policies (answers for WhatsApp and your store)

Link: [Settings → Policies](/dashboard/settings?tab=policies). Owners and admins can edit it.

The PostBus WhatsApp assistant uses these texts to answer customers. Matching is keyword-based, not AI search. Order and tracking questions still use live shipment data. **Terms & conditions** and **Privacy policy** also appear on your public storefront.

There are five cards: **Shipping policy**, **Contact information**, **Return / exchange**, **Terms & conditions** and **Privacy policy**. For each one:

1. Turn **Answer on WhatsApp** on or off.
2. Write the **Policy text** (up to 8,000 characters).
3. Optionally add **Extra keywords**, comma-separated. The card lists the words it already matches.
4. Click the card's save button, for example **Save Shipping policy**.

If **Contact information** is empty, your store phone, email and address are used instead.
