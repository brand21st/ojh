/** Orders views, shared by the server page (reads ?show=) and the client Orders page. */
export type OrdersTab = "unfulfilled" | "booked" | "all";

export const ORDERS_TABS: Array<{ id: OrdersTab; label: string }> = [
  { id: "unfulfilled", label: "Unfulfilled" },
  { id: "booked", label: "Booked" },
  { id: "all", label: "All" },
];

/** Maps ?show= to a view so Home's stats can open the matching list. Unknown values fall back to Unfulfilled. */
export function ordersTabFromShow(show: string | string[] | undefined): OrdersTab {
  const value = Array.isArray(show) ? show[0] : show;
  return ORDERS_TABS.find((tab) => tab.id === value)?.id ?? "unfulfilled";
}
