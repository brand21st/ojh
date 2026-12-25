/** The tool table on /developers/mcp. tool-docs.test.ts fails when it no longer matches AI_TOOLS. */
export type AiToolDoc = { name: string; answers: string; required?: string[]; optional?: string[] };

export const AI_TOOL_DOCS: readonly AiToolDoc[] = [
  {
    name: "list_orders",
    answers: "Orders, newest first. Filter by status, date or order number.",
    optional: ["status", "from", "to", "order_number", "page", "limit"],
  },
  { name: "get_order", answers: "One order with its items, amounts, parcel status and last booking error.", required: ["order"] },
  {
    name: "list_failed_bookings",
    answers: "Parcels India Post did not accept, with the reason.",
    optional: ["from", "to", "page", "limit"],
  },
  {
    name: "track_parcel",
    answers: "Where a parcel is, with up to 10 of the latest updates.",
    required: ["order_or_tracking_number"],
  },
  {
    name: "list_delivery_problems",
    answers: "Parcels that could not be delivered, are coming back or have come back.",
    required: ["type"],
    optional: ["limit"],
  },
  {
    name: "get_totals",
    answers: "How many orders and parcels are ready, booked, moving, delivered or failed. Up to 92 days.",
    optional: ["from", "to"],
  },
  {
    name: "get_revenue",
    answers: "Order value by COD, prepaid and store, without cancelled orders. Up to 366 days.",
    optional: ["from", "to", "by_day"],
  },
  { name: "list_labels", answers: "Parcels with labels, and links to the PDFs.", optional: ["from", "to", "order_number", "page"] },
  { name: "list_manifests", answers: "Manifests, and links to the Excel and PDF files.", optional: ["from", "to", "status", "page"] },
  {
    name: "list_invoices",
    answers: "Sales or shipping invoices with amounts, and links to the PDFs.",
    required: ["kind"],
    optional: ["from", "to", "search", "page"],
  },
  {
    name: "export_report",
    answers: "One PDF, Excel or CSV file of orders, parcels, revenue or invoices. A PDF holds up to 1,000 rows; Excel and CSV hold up to 10,000.",
    required: ["report", "format", "from", "to"],
    optional: ["status"],
  },
  {
    name: "get_shipping_rate",
    answers: "An India Post price estimate from your pickup PIN code.",
    required: ["destination_pincode", "weight_grams", "length_cm", "width_cm", "height_cm"],
    optional: ["service", "cod_amount"],
  },
  { name: "lookup_pincode", answers: "City, state and post offices for a PIN code.", required: ["pincode"] },
];
