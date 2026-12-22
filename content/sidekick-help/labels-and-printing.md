# Labels and printing

> DRAFT — needs PostBus team review
> Covers: labels page, download India Post label, shipping slip, print selected labels, reprint, retry incomplete labels, multi print, A4 sheet of labels, label size A6 4x6, paper preset, Windows Print Agent pairing code, USB label printer, automatic label printing, shipping label templates

## The Labels page

[Labels](/dashboard/labels) shows one row per booked shipment. Owners, admins, managers and operators can print. Viewers and packers can view and download.

Each row has:

- **India Post Label** (official barcode PDF) and **Download Label PDF**.
- **Shipping Slip**, **Download Slip PDF** and **Print Shipping Slip**.
- **Retry** if a label file is missing, and **Reprint** if a print failed.

Filter by date, source, **Incomplete** or **Not downloaded**, or search by order, tracking or barcode. **Retry incomplete** regenerates missing files.

## Printing or downloading many labels

1. Tick the rows you want.
2. Click **Print Selected** (one PDF to your printer) or **Download Selected**.

This needs a plan with bulk tools; otherwise you'll see **Upgrade plan**. Which plan includes it: Ask the PostBus team.

## Multi print (several labels on one sheet)

Open [Multi print](/dashboard/labels/multi-print) under Labels. It needs a plan with Multi print.

1. **Choose labels:** pick orders from **Generated labels**, or type an **Order ID**, set **Copies** and click **Add order**. Only orders with a generated label appear.
2. **Arrange sheet:** choose the **Paper** (A4, A3, A5, A6, 4×6 or **Custom size** in mm) and a quantity preset. Adjust gaps, rotation, size, rows or columns if needed. **Save as default** keeps your layout.
3. **Review & print:** check each sheet, then **Preview**, **Download** or **Print**.

Viewers can preview and download but not print.

## Printing settings

Open [Settings → Printing](/dashboard/settings?tab=printing). Owners, admins and managers can change these.

### Pair the Windows Print Agent

1. Install and open the PostBus Print Agent on your packing computer. Where to download it: Ask the PostBus team.
2. The Windows app shows an 8-character code.
3. Under **Windows Print Agent → Pair a new computer**, enter the code (XXXX-XXXX) and click **Pair**.
4. Under **Computers**, click **Use for printing** on that computer. Use **Revoke** to remove access.
5. In **Print defaults**, choose the **Print Agent computer** and **Windows printer**.

Jobs stay on the chosen computer; they don't move to another PC if it's offline.

### Paper preset

**Paper preset** sets the paper for labels sent through the Windows agent: A6, 4 × 6 in, A5, A4 or A3.

### Browser USB printer

Under **Browser USB**, click **Connect USB printer** and pick your label printer. Then use **Test print** and **Set as default**. This works only in browsers that support direct USB printing; otherwise use the Print Agent. Which printer models work: Ask the PostBus team.

### Automatic printing

Turn on **Automatic printing** to print new labels when the agent is online. While off, new labels stay queued. The same switch is **Auto Label Printing** on [Automation](/dashboard/automation). It needs a plan that includes automation.

## Shipping label templates

**Shipping templates** on the Labels page opens [Shipping label templates](/dashboard/labels/templates). Click **New India Post template** to design your own label, then **Set as default**. This needs a plan with custom packing labels.
