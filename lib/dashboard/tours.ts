import type { DriveStep } from "driver.js";

/**
 * Task tours for onboarding. Each tour runs on one page and only points at things:
 * every step over a save / booking surface disables interaction with the highlighted element,
 * and no step clicks anything on the user's behalf. A tour never books or saves.
 */
export type TourId = "connect_india_post" | "book_first_order" | "print_label";

export type TourDef = { path: string; steps: DriveStep[] };

const look = { disableActiveInteraction: true } as const;

export const TOURS: Record<TourId, TourDef> = {
  connect_india_post: {
    path: "/dashboard/integrations/india-post",
    steps: [
      {
        element: "[data-tour='ip-connection']",
        ...look,
        popover: {
          title: "Your India Post login",
          description:
            "Enter the API username and password from your India Post contract, plus your Customer ID. Your post office or the India Post business team gives you these.",
        },
      },
      {
        element: "[data-tour='ip-pickup']",
        ...look,
        popover: {
          title: "Pickup office",
          description: "Search your pincode and pick the post office where you hand over parcels.",
        },
      },
      {
        element: "[data-tour='ip-barcode']",
        ...look,
        popover: {
          title: "Barcode (AWB) series",
          description: "Add the barcode range your post office allotted you. PostBus uses the next free number for each booking.",
        },
      },
      {
        element: "[data-tour='ip-save']",
        ...look,
        popover: {
          title: "Save when you are ready",
          description: "Click Save yourself once the details are filled in. The tour never saves for you.",
        },
      },
    ],
  },
  book_first_order: {
    path: "/dashboard/orders",
    steps: [
      {
        element: "[data-tour='orders-table']",
        ...look,
        popover: {
          title: "Pick an order",
          description:
            "Tick an order that is ready to ship. Check the address and weight, then use Book with India Post. Booking uses a real barcode, so the tour leaves that click to you.",
        },
      },
    ],
  },
  print_label: {
    path: "/dashboard/labels",
    steps: [
      {
        element: "[data-tour='labels-table']",
        ...look,
        popover: {
          title: "Print the label",
          description: "Booked shipments appear here. Download the PDF or send it to your Print Agent, then stick it on the parcel.",
        },
      },
    ],
  },
};

export const PENDING_TOUR_KEY = "postbus.onboarding.pending-tour.v1";

export function isTourId(value: unknown): value is TourId {
  return typeof value === "string" && value in TOURS;
}

export function pendingTourFor(value: string | null, pathname: string): TourId | null {
  if (!isTourId(value)) return null;
  return TOURS[value].path === pathname ? value : null;
}
