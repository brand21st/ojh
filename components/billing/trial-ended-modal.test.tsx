/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TrialEndedModal } from "@/components/billing/trial-ended-modal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const page = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => page.path }));

it("covers the dashboard, but not billing or a file link", async () => {
  const shownOn = async (path: string) => {
    page.path = path;
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(<TrialEndedModal open />));
    const shown = document.body.textContent?.includes("Has Ended");
    await act(async () => root.unmount());
    document.body.replaceChildren();
    return shown;
  };
  expect(await shownOn("/dashboard/orders")).toBe(true);
  expect(await shownOn("/dashboard/billing")).toBe(false);
  expect(await shownOn("/dashboard/files/w1/sales-invoice/i1")).toBe(false);
});
