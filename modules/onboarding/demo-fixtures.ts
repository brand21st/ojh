/**
 * Demo mode data. Pure and in-memory: nothing here touches the database, India Post, barcode
 * series, usage limits, notifications or analytics. Barcodes start with DEMO so they can never be
 * mistaken for (or collide with) a real India Post article number.
 */

export type DemoOrder = {
  id: string;
  orderNumber: string;
  customer: string;
  phone: string;
  city: string;
  pincode: string;
  weightGrams: number;
  service: "Speed Post" | "Registered Parcel";
  amountRupees: number;
};

export const DEMO_ORDERS: readonly DemoOrder[] = [
  { id: "demo-1", orderNumber: "DEMO-1001", customer: "Sample Customer A", phone: "+91 00000 00001", city: "Kochi", pincode: "682001", weightGrams: 450, service: "Speed Post", amountRupees: 799 },
  { id: "demo-2", orderNumber: "DEMO-1002", customer: "Sample Customer B", phone: "+91 00000 00002", city: "Chennai", pincode: "600001", weightGrams: 1200, service: "Registered Parcel", amountRupees: 1499 },
  { id: "demo-3", orderNumber: "DEMO-1003", customer: "Sample Customer C", phone: "+91 00000 00003", city: "Lucknow", pincode: "226001", weightGrams: 300, service: "Speed Post", amountRupees: 349 },
  { id: "demo-4", orderNumber: "DEMO-1004", customer: "Sample Customer D", phone: "+91 00000 00004", city: "Pune", pincode: "411001", weightGrams: 2500, service: "Speed Post", amountRupees: 2199 },
  { id: "demo-5", orderNumber: "DEMO-1005", customer: "Sample Customer E", phone: "+91 00000 00005", city: "Guwahati", pincode: "781001", weightGrams: 800, service: "Registered Parcel", amountRupees: 999 },
];

export function simulateBooking(order: DemoOrder): { barcode: string; status: "BOOKED" } {
  const digits = order.orderNumber.replace(/\D/g, "").padStart(9, "0").slice(-9);
  return { barcode: `DEMO${digits}IN`, status: "BOOKED" };
}

export type DemoState = {
  booked: Record<string, { barcode: string }>;
  labelled: string[];
};

export type DemoAction = { type: "book"; orderId: string } | { type: "label"; orderId: string } | { type: "reset" };

export function initialDemoState(): DemoState {
  return { booked: {}, labelled: [] };
}

export function demoReducer(state: DemoState, action: DemoAction): DemoState {
  if (action.type === "reset") return initialDemoState();
  const order = DEMO_ORDERS.find((o) => o.id === action.orderId);
  if (!order) return state;
  if (action.type === "book") {
    if (state.booked[order.id]) return state;
    return { ...state, booked: { ...state.booked, [order.id]: { barcode: simulateBooking(order).barcode } } };
  }
  if (!state.booked[order.id] || state.labelled.includes(order.id)) return state;
  return { ...state, labelled: [...state.labelled, order.id] };
}
