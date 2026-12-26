// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "@/app/(site)/dashboard/ai-accountant/settings/page";

const api = vi.fn();
const navigation = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), useSearchParams: () => new URLSearchParams(navigation.query) }));
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<object>()), api: (...args: unknown[]) => api(...args) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const GSTIN = "32ABCDE1234F1Z5";
let answer: boolean | null;
let gstin: string | null;
let from: string | null;
let role: string;
let saves: Array<Record<string, unknown>>;
let client: QueryClient;
let host: HTMLDivElement;
let root: Root;

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
async function open() {
  await act(async () => root.render(<QueryClientProvider client={client}><SettingsPage /></QueryClientProvider>));
  await settle();
  // The status loads once the form is there.
  await settle();
}
const field = (label: string) => [...host.querySelectorAll("label")].find((node) => node.textContent!.trim().startsWith(label));
const input = (label: string) => {
  const node = field(label);
  return node ? ((node.control ?? host.querySelector(`#${node.htmlFor}`)) as HTMLInputElement) : null;
};
const press = async (label: string) => { await act(async () => input(label)!.click()); };
async function type(label: string, value: string) {
  await act(async () => {
    const node = input(label)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (name: string) => [...host.querySelectorAll("button")].find((node) => node.textContent!.trim() === name);
const save = async () => { await act(async () => button("Save settings")!.click()); await settle(); return saves.at(-1)!; };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T19:00:00Z"));
  answer = null;
  gstin = null;
  from = null;
  role = "OWNER";
  navigation.query = "";
  saves = [];
  api.mockReset();
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return void saves.push(JSON.parse(String(init.body)));
    if (path === "/api/v1/me") return { user: { id: "user-1" }, organization: { id: "org-1" }, role };
    if (path.endsWith("/settings")) {
      return { settings: { gst_registered: answer, gst_registered_from: from, tax_inclusive: true, fiscal_year_start_month: 4, default_rate_bps: null, default_hsn: null, books_start_date: null, costs_acknowledged: false }, registration: gstin ? { gstin, legal_name: null } : null };
    }
    return {
      gst: { registered: answer, answered: answer === false || Boolean(answer && gstin), gstin, needsItemRates: false }, update: { state: "idle" }, lastSyncedAt: null,
      addon: { status: "ACTIVE", currentPeriodEnd: null }, quota: { included: 0, used: 0, remaining: 0 }, counts: { activeProducts: 0, productsMissingRate: 0, productsMissingCost: 0, codToReview: 0 }, setup: { steps: [], done: 0, total: 0 },
    };
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("what a changed default rate does", () => {
  const TEXT = "Past orders without your GST rate get it once. Later changes apply to new orders only, unless you apply them to past orders on the GST page.";
  const link = () => [...host.querySelectorAll("a")].find((node) => node.textContent!.includes("Apply to past orders"));

  it("is said to registered sellers, with a link for those who can change it", async () => {
    answer = true;
    gstin = GSTIN;
    await open();
    expect(host.textContent).toContain(TEXT);
    expect(link()!.getAttribute("href")).toBe("/dashboard/ai-accountant/gst#rates");
    // Leaving now would lose the new rate and apply the old one.
    await act(async () => {
      const rate = host.querySelector<HTMLSelectElement>("#rate")!;
      rate.value = "500";
      rate.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(link()).toBeUndefined();
  });

  it("has no link for a viewer, and is not said without a registration", async () => {
    answer = true;
    gstin = GSTIN;
    role = "VIEWER";
    await open();
    expect(host.textContent).toContain(TEXT);
    expect(link()).toBeUndefined();
    await press("No");
    expect(host.textContent).not.toContain(TEXT);
  });
});

describe("the GST answer in Settings", () => {
  it("starts unanswered, and saving something else does not answer it", async () => {
    await open();
    expect([input("Yes")!.checked, input("No")!.checked]).toEqual([false, false]);
    expect(button("Update now")!.disabled).toBe(true);
    await press("My prices include GST");
    expect(await save()).not.toHaveProperty("gstRegistered");
  });

  it("No can be saved", async () => {
    await open();
    await press("No");
    expect(input("GSTIN")).toBeNull();
    expect(await save()).toMatchObject({ gstRegistered: false });
  });

  it("a first Yes needs a GSTIN and charges GST always unless a day is given", async () => {
    await open();
    await press("Yes");
    expect(button("Save settings")!.disabled).toBe(true);
    expect(input("Charging GST from")!.value).toBe("");
    await type("GSTIN", GSTIN);
    expect(await save()).toMatchObject({ gstRegistered: true, gstin: GSTIN, gstRegisteredFrom: null });
  });

  it("a saved No turned into Yes asks since when, today at first", async () => {
    answer = false;
    await open();
    expect(input("No")!.checked).toBe(true);
    expect(field("Charging GST from")).toBeUndefined();
    await press("Yes");
    expect(input("Charging GST from")!.value).toBe("2026-12-25");
    await type("GSTIN", GSTIN);
    await type("Charging GST from", "2026-12-01");
    expect(await save()).toMatchObject({ gstRegistered: true, gstRegisteredFrom: "2026-12-01" });
  });

  it("the day can be cleared when a No was a mistake", async () => {
    answer = false;
    gstin = GSTIN;
    await open();
    await press("Yes");
    await type("Charging GST from", "");
    expect(await save()).toMatchObject({ gstRegistered: true, gstRegisteredFrom: null });
  });

  it("the link from the overview question chooses Yes, and only Save saves it", async () => {
    navigation.query = "gst=yes";
    await open();
    expect(input("Yes")!.checked).toBe(true);
    expect(input("GSTIN")).not.toBeNull();
    expect(saves).toEqual([]);
    await act(async () => button("Discard")!.click());
    expect(input("Yes")!.checked).toBe(false);
  });

  it("the link does not change an answer that is saved", async () => {
    navigation.query = "gst=yes";
    answer = false;
    await open();
    expect(input("No")!.checked).toBe(true);
    expect(button("Save settings")).toBeUndefined();
  });

  it("a saved Yes shows since when and lets it be changed", async () => {
    answer = true;
    gstin = GSTIN;
    from = "2026-12-20";
    await open();
    expect(input("Yes")!.checked).toBe(true);
    expect(input("Charging GST from")!.value).toBe("2026-12-20");
    expect(host.textContent).toContain("A later date does not take out GST that is already in your books.");
    await type("Charging GST from", "2026-10-01");
    expect(await save()).toMatchObject({ gstRegistered: true, gstRegisteredFrom: "2026-10-01" });
    expect(button("Update now")!.disabled).toBe(false);
  });
});
