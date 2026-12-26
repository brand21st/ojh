/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { PlanEndingBanner } from "@/components/billing/plan-ending-banner";
import type { MeResponse } from "@/types/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const page = vi.hoisted(() => ({ path: "/dashboard/orders" }));
vi.mock("next/navigation", () => ({ usePathname: () => page.path }));

const me = (change: Partial<MeResponse> = {}, endsAt = "2027-01-01T06:30:00.000Z") =>
  ({
    user: { id: "u1" },
    organization: { id: "org1", name: "Shop" },
    permissions: ["org.billing"],
    subscription: { status: "ACTIVE", planName: "Business", planEnding: { endsAt, canStartMonthly: true } },
    ...change,
  }) as unknown as MeResponse;

const DAY1 = Date.parse("2026-12-28T05:00:00.000Z");
const DAY2 = Date.parse("2026-12-29T05:00:00.000Z");

async function show(value: MeResponse, now = DAY1) {
  document.body.replaceChildren();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<PlanEndingBanner me={value} now={now} />));
  return { text: () => document.body.textContent ?? "", root };
}

beforeEach(() => {
  page.path = "/dashboard/orders";
  window.localStorage.clear();
});

it("shows the reminder with a way to continue the plan", async () => {
  const view = await show(me());
  expect(view.text()).toContain("Your Business plan ends in 4 days, on 1 January 2027.");
  expect(document.querySelector("a")?.getAttribute("href")).toBe("/dashboard/billing#plans");
});

it("stays hidden for the rest of the day once dismissed, and returns the next day", async () => {
  const view = await show(me());
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Hide until tomorrow"]')!.click());
  expect(view.text()).toBe("");
  expect((await show(me())).text()).toBe("");
  expect((await show(me(), DAY2)).text()).toContain("ends in 3 days");
});

it("does not carry a dismissal over to another workspace", async () => {
  await show(me());
  await act(async () => document.querySelector("button")!.click());
  const other = me({ organization: { id: "org2", name: "Other" } as MeResponse["organization"] });
  expect((await show(other)).text()).toContain("ends in 4 days");
});

it("is only for people who can pay, and is hidden on Billing", async () => {
  expect((await show(me({ permissions: ["orders.read"] as never }))).text()).toBe("");
  page.path = "/dashboard/billing";
  expect((await show(me())).text()).toBe("");
});
