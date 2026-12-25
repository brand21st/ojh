# Manifests

> DRAFT — needs PostBus team review
> Covers: what is a manifest, create manifest, close manifest, reopen manifest, mark handed over, add ready shipments, remove shipment from manifest, manifest PDF, India Post Excel, email manifest to post office, send manifest on WhatsApp, manifest email settings, not scanned by India Post

A manifest is the list of parcels you hand over to India Post for one booking office and one date. Open [Manifest](/dashboard/manifests) in the sidebar.

## How a manifest is built

You do not create one by hand. Once a booked shipment has its label, it joins that day's draft for its booking office (when **Auto manifest** is on in [Automation](/dashboard/automation)).

- **Add ready shipments** puts labelled shipments that are on no manifest into the draft for the day they were booked.
- Inside a draft, **Add shipments** lets you tick unmanifested shipments booked that date.
- To take a parcel off a draft, use the remove button on its row, then **Remove shipment**.

The **Not scanned by India Post** card counts parcels handed over 24+ hours ago with no scan. Tabs filter by **Drafts**, **Closed** and **Handed over**.

## Close and hand over

1. Open the draft.
2. Click **Close manifest**, then confirm. The articles lock and the manifest gets its number. New bookings for that office today start a new draft.
3. Download what you need from **Export**.
4. After pickup, click **Mark handed over**. Fill in **Received by**, **Notes** and optionally a **Signed copy** (PDF, JPG or PNG up to 10 MB). Click **Mark handed over**.

**Reopen** unlocks a closed manifest until it is handed over.

## Downloads

**Export** has **Export India Post Excel**, **Handover Excel**, **CSV** and **PDF**. All four use the same 49 ArticleDetails columns.

If **Handover check** lists shipments that need correction, the handover Excel and CSV are blocked until you fix them. Warnings do not block. If you see **Sender Details Incomplete**, click **Update Sender Details** and complete your sender address in [Settings](/dashboard/settings).

## Send by email or WhatsApp

Once a manifest is closed or handed over:
- **Send manifest via email**: check recipients, click **Send email**.
- **Send manifest via WhatsApp** (Powered by Vachat): add 10-digit Indian mobiles, click **Send WhatsApp**.

Both send the **India Post Excel (.xlsx)**, not the PDF. **Email history** and **WhatsApp history** list each send. "Sent" means the mail server accepted it, not that India Post received the parcels.

## Automatic sending

Click **Email settings** on the Manifests page ([Manifest settings](/dashboard/manifests/settings)).

1. Turn on **Automatically email manifest** and add **India Post email recipients**. Optional: **Booking office recipients**, **Reply-To**, **CC**.
2. Under **Automated WhatsApp delivery**, turn on **Automatically send manifest on WhatsApp** and add **WhatsApp recipients**. **Test connection** checks Vachat.
3. Click **Save settings** in each card.

Both send once, when a manifest is closed. Adding a shipment to a draft sends nothing. If a card says delivery is turned off on this server: Ask the PostBus team. Recipient limits and the Vachat template setup: Ask the PostBus team.

## Who can do what

- Anyone with Manifest access can view and download.
- Owners, admins, managers and operators can add, remove, close, reopen, hand over and send.
- Only owners, admins and managers can change **Email settings**.

Which plans include manifests: Ask the PostBus team.
