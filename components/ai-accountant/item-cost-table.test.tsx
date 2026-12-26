// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductsPage from "@/app/(site)/dashboard/ai-accountant/products/page";
import { clearItemCosts } from "@/components/ai-accountant/item-cost-store";
import { ItemCostTable } from "@/components/ai-accountant/item-cost-table";
import { signOutTo } from "@/lib/auth/leave-session";
import { ApiError } from "@/lib/hooks/use-api";
import type { SoldItem } from "@/modules/ai-accountant/items";

const api = vi.fn();
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<object>()), api: (...args: unknown[]) => api(...args) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const navigation = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), useSearchParams: () => new URLSearchParams(navigation.query) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signOut: async () => ({ error: null }) } }) }));

const item = (key: string, title: string, extra: Partial<SoldItem> = {}): SoldItem => ({
  itemKey: key, title, variant: null, sku: null, orders: 3, quantity: 4, lastSold: "2026-12-20", hsnSac: null, rateBps: null, unitCostPaise: null, ...extra,
});
const TEE_M = item("v:1", "Tee", { variant: "M" });
const TEE_L = item("v:2", " tee", { variant: "L" });
const TEE_XL = item("v:3", "TEE", { variant: "XL", unitCostPaise: 9000 });
const MUG = item("t:mug|", "Mug", { unitCostPaise: 5000, rateBps: 1800, hsnSac: "6912" });
const CAP = item("s:cap", "Cap", { sku: "CAP" });

type Save = { expectedOrganizationId?: string; items: Array<Record<string, unknown> & { itemKey: string }>; appliesFrom: string };
/** What the server has now, and every save it was sent. */
let server: SoldItem[];
let saves: Save[];
/** Who the server says is signed in. */
let me: { user: { id: string }; organization: { id: string }; role: string; permissions?: string[] };
let gst: { needsItemRates: boolean; registered?: boolean };
let onSave: (save: Save, call: number) => void;
let client: QueryClient;
let host: HTMLDivElement;
let root: Root;

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
async function open(items: SoldItem[]) {
  server = items;
  await act(async () => root.render(<QueryClientProvider client={client}><ProductsPage /></QueryClientProvider>));
  await settle();
}
const goAway = async () => { await act(async () => root.render(<p>Orders</p>)); await settle(); };
/** Holds every save until it is let through. */
function holdSaves() {
  const answer = api.getMockImplementation()!;
  const waiting: Array<() => void> = [];
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method) await new Promise<void>((resolve) => waiting.push(resolve));
    return answer(path, init);
  });
  return async () => { await act(async () => waiting.shift()!()); await settle(); };
}
const all = <T extends Element>(selector: string) => [...document.querySelectorAll<T>(selector)];
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const find = (name: string) => all<HTMLButtonElement>("button").filter((b) => (b.getAttribute("aria-label") ?? b.textContent!.trim()) === name).at(-1);
async function click(name: string) {
  const button = find(name);
  if (!button) throw new Error(`No button "${name}"`);
  if (button.disabled) throw new Error(`Button "${name}" is disabled`);
  await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); button.click(); });
  await settle();
}
const box = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
const cost = (name: string) => box(`Cost each for ${name}`);
const costs = () => all<HTMLInputElement>('input[aria-label^="Cost each for"]').map((input) => input.getAttribute("aria-label")!.replace("Cost each for ", ""));
async function type(input: HTMLInputElement | HTMLTextAreaElement | null, value: string) {
  await act(async () => {
    input!.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const leave = () => act(async () => (document.activeElement as HTMLElement).blur());
const press = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const missingFilter = () => box("Missing cost") as unknown as HTMLInputElement;
const errorOf = (input: HTMLInputElement) => (input.getAttribute("aria-invalid") === "true" ? document.getElementById(input.getAttribute("aria-describedby")!)!.textContent : null);
const showAll = () => act(async () => missingFilter().click());
const wouldWarn = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.warning.mockReset();
  toast.dismiss.mockReset();
  clearItemCosts();
  navigation.query = "";
  gst = { needsItemRates: true };
  me = { user: { id: "user-1" }, organization: { id: "org-1" }, role: "OWNER" };
  saves = [];
  onSave = () => undefined;
  api.mockReset();
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/v1/me") return me;
    if (path === "/api/v1/ai-accountant/status") return { gst, booksFrom: "2026-04-01", update: { state: "idle" } };
    expect(path).toBe("/api/v1/ai-accountant/items");
    if (!init?.method) return { organizationId: me.organization.id, items: server.map((row) => ({ ...row })), missingCost: 0, missingRate: 0 };
    const { expectedOrganizationId, ...save } = JSON.parse(String(init.body)) as Save;
    if (expectedOrganizationId !== me.organization.id) {
      throw new ApiError("You are signed in to a different workspace now. Nothing was saved.", 409, [{ code: "CONFLICT" }]);
    }
    saves.push(save);
    onSave(save, saves.length);
    server = server.map((row) => ({ ...row, ...save.items.find((sent) => sent.itemKey === row.itemKey) }));
    return { saved: save.items.length };
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("says what a changed GST rate does, to registered sellers only", async () => {
  const NOTE = "Past orders get your GST rate once, the default included. Later changes apply to new orders only, unless you apply them on the GST page.";
  gst = { needsItemRates: false, registered: true };
  await open([TEE_M]);
  expect(text()).toContain(NOTE);
  expect(all<HTMLAnchorElement>("a").find((node) => node.textContent === "GST page")!.getAttribute("href")).toBe("/dashboard/ai-accountant/gst#rates");
  gst = { needsItemRates: false, registered: false };
  await act(async () => client.invalidateQueries());
  await settle();
  expect(text()).not.toContain("Past orders get");
});

describe("saving", () => {
  it("saves only edited rows", async () => {
    await open([TEE_M, MUG, CAP]);
    await type(cost("Cap, SKU CAP"), "₹1,250.50");
    await showAll();
    await type(box("GST rate for Mug"), "5");
    await type(cost("Tee, M"), "");
    expect(text()).toContain("2 unsaved products");
    await click("Save changes");
    expect(saves).toEqual([
      {
        appliesFrom: "today",
        items: [
          { itemKey: "s:cap", title: "Cap", variant: null, sku: "CAP", unitCostPaise: 125050 },
          { itemKey: "t:mug|", title: "Mug", variant: null, sku: null, rateBps: 500 },
        ],
      },
    ]);
    expect(toast.success).toHaveBeenCalledWith("Saved. Your books are updating.");
    expect(text()).not.toContain("unsaved");
    expect(cost("Cap, SKU CAP")!.value).toBe("1250.50");
  });

  it("clears a GST rate and HSN but never a cost", async () => {
    await open([MUG]);
    await type(box("GST rate for Mug"), "");
    await type(box("HSN for Mug"), "");
    await type(cost("Mug"), "");
    await leave();
    expect(cost("Mug")!.value).toBe("50");
    expect(document.getElementById(cost("Mug")!.getAttribute("aria-describedby")!)!.textContent).toBe("A cost can be changed but not removed.");
    await click("Save changes");
    expect(saves[0]!.items).toEqual([{ itemKey: "t:mug|", title: "Mug", variant: null, sku: null, rateBps: null, hsnSac: null }]);
  });

  it("blocks only the rows it cannot read", async () => {
    await open([TEE_M, CAP, TEE_L]);
    await type(cost("Tee, M"), "0");
    await type(cost("tee, L"), "5o");
    expect(errorOf(cost("Tee, M")!)).toBe("Cost must be more than zero.");
    expect(errorOf(cost("tee, L")!)).toBe("Enter the cost in rupees, like 250 or 249.50.");
    expect(find("Save changes")!.disabled).toBe(true);
    await type(cost("Cap, SKU CAP"), "20");
    await click("Save changes");
    expect(saves).toHaveLength(1);
    expect(saves[0]!.items.map((sent) => sent.itemKey)).toEqual(["s:cap"]);
    expect(cost("Tee, M")!.value).toBe("0");
    expect(text()).toContain("2 products need fixing before they can be saved");
  });

  it("leaves out a product whose name is too long and says which", async () => {
    const long = item(`t:${"x".repeat(900)}|`, "x".repeat(900));
    await open([long, CAP]);
    await type(cost("x".repeat(900)), "10");
    await type(cost("Cap, SKU CAP"), "20");
    await click("Save changes");
    expect(saves[0]!.items.map((sent) => sent.itemKey)).toEqual(["s:cap"]);
    expect(text()).toContain(`Not saved: ${"x".repeat(60)}…`);
    expect(text()).toContain("too long");
  });

  it("keeps edits when saving fails", async () => {
    onSave = () => { throw new Error("Could not save your products. Please try again."); };
    await open([TEE_M, CAP]);
    await type(cost("Tee, M"), "75");
    await click("Save changes");
    expect(document.querySelector("[role=alert]")!.textContent).toContain("Could not save your products. Please try again.");
    expect(cost("Tee, M")!.value).toBe("75");
    expect(toast.success).not.toHaveBeenCalled();
    onSave = () => undefined;
    await click("Save changes");
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(saves[1]).toEqual(saves[0]);
  });

  it("sends more than 500 in parts and keeps the part that failed", async () => {
    const many = Array.from({ length: 636 }, (_, i) => item(`s:p${i}`, `P${i}`, { sku: `P${i}` }));
    await open(many);
    await click("Paste from Excel");
    await type(document.querySelector("textarea"), many.map((row) => `${row.sku}\t10`).join("\r\n"));
    await click("Fill 636 products");
    expect(saves).toEqual([]);
    onSave = (_save, call) => { if (call === 2) throw new Error("Network problem."); };
    await click("Save changes");
    expect(saves.map((save) => save.items.length)).toEqual([500, 136]);
    expect(document.querySelector("[role=alert]")!.textContent).toBe("Saved 500 of 636 products. The rest are still here. Network problem.");
    expect(text()).toContain("136 unsaved products");
    onSave = () => undefined;
    await click("Save changes");
    expect(saves[2]!.items).toEqual(saves[1]!.items);
    expect(text()).not.toContain("unsaved");
  }, 30_000);

  it("keeps what is typed while a save runs", async () => {
    await open([TEE_M, CAP]);
    const finish = holdSaves();
    await type(cost("Tee, M"), "75");
    await click("Save changes");
    expect(find("Save changes") ?? find("Saving…")).toHaveProperty("disabled", true);
    await type(cost("Cap, SKU CAP"), "20");
    await finish();
    expect(saves[0]!.items).toHaveLength(1);
    expect(cost("Cap, SKU CAP")!.value).toBe("20");
    expect(text()).toContain("1 unsaved product");
  });
});

describe("changing a cost", () => {
  it("asks how to apply a changed cost, not a first cost", async () => {
    await open([TEE_M, MUG]);
    await type(cost("Tee, M"), "75");
    await click("Save changes");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(saves[0]!.appliesFrom).toBe("today");

    await type(cost("Mug"), "60");
    await click("Save changes");
    expect(saves).toHaveLength(1);
    const dialog = document.querySelector("[role=dialog]")!;
    const choices = [...dialog.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    expect(choices.map((choice) => [choice.labels![0]!.textContent, choice.checked])).toEqual([
      [expect.stringMatching(/^From today/), true],
      [expect.stringMatching(/^Fix past orders too/), false],
    ]);
    expect(dialog.textContent).not.toContain("first cost");
    expect(choices[1]!.labels![0]!.textContent).toMatch(/orders booked from 1 Apr 2026/);
    expect(choices[1]!.labels![0]!.textContent).toContain("Orders already returned keep the old cost.");
    await act(async () => choices[1]!.click());
    await click("Save");
    expect(saves[1]).toMatchObject({ appliesFrom: "start", items: [{ itemKey: "t:mug|", unitCostPaise: 6000 }] });
  });

  it("does not ask when a stored cost stays the same", async () => {
    await open([MUG]);
    await type(cost("Mug"), "50.00");
    await type(box("HSN for Mug"), "6911");
    await click("Save changes");
    expect(saves[0]!.items[0]).not.toHaveProperty("unitCostPaise");
  });

  it("says first costs cover all past orders in a mixed save, and closes without saving", async () => {
    await open([TEE_M, MUG]);
    await type(cost("Tee, M"), "75");
    await showAll();
    await type(cost("Mug"), "60");
    await click("Save changes");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("1 product gets its first cost. A first cost always covers all past orders.");
    await press("Escape");
    await settle();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(saves).toEqual([]);
    expect(text()).toContain("2 unsaved products");
  });
});

describe("same cost for all variants", () => {
  it("same cost fills only the same product's variants", async () => {
    await open([TEE_M, TEE_L, CAP, MUG]);
    expect(find("Same cost for all variants of Cap, SKU CAP")).toBeUndefined();
    await type(cost("Tee, M"), "75");
    await type(box("GST rate for Tee, M"), "5");
    await click("Same cost for all variants of Tee, M");
    expect(cost("tee, L")!.value).toBe("75");
    expect(box("GST rate for tee, L")!.value).toBe("");
    expect(cost("Cap, SKU CAP")!.value).toBe("");
  });

  it("replaces other costs only after saying how many", async () => {
    await open([TEE_M, TEE_L, TEE_XL]);
    await type(cost("Tee, M"), "75");
    await click("Same cost for all variants of Tee, M");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("1 other variant already has a different cost");
    expect(cost("tee, L")!.value).toBe("");
    await click("Only fill empty costs");
    expect(cost("tee, L")!.value).toBe("75");
    expect(cost("TEE, XL")).toBeNull();
    await click("Same cost for all variants of Tee, M");
    await click("Replace 1 cost");
    expect(cost("TEE, XL")!.value).toBe("75");
  });
});

describe("paste from Excel", () => {
  it("paste shows lines it could not match", async () => {
    await open([TEE_M, TEE_L, MUG]);
    await click("Paste from Excel");
    await type(document.querySelector("textarea"), "Name\tCost\tGST %\tHSN\nTee\t80\t5\t6109\nHat\t10\nMug\t0\nTEE\t85");
    const dialog = document.querySelector("[role=dialog]")!.textContent!;
    expect(dialog).toContain("Line 3: Hat");
    expect(dialog).toContain("Line 4: Mug. Cost must be more than zero.");
    expect(dialog).toContain("Line 5 changes values from line 2 for 2 products.");
    expect(cost("Tee, M")!.value).toBe("");
    await click("Fill 2 products");
    expect([cost("Tee, M")!.value, cost("tee, L")!.value]).toEqual(["85", "85"]);
    expect(saves).toEqual([]);
    expect(text()).toContain("2 unsaved products");
  });
});

describe("finding rows", () => {
  it("shows rows without a cost first and keeps edited rows in view", async () => {
    await open([TEE_M, MUG, CAP]);
    expect(missingFilter().checked).toBe(true);
    expect(costs()).toEqual(["Tee, M", "Cap, SKU CAP"]);
    await type(cost("Tee, M"), "7");
    expect(costs()).toEqual(["Tee, M", "Cap, SKU CAP"]);
    await showAll();
    await type(box("HSN for Mug"), "6911");
    await showAll();
    expect(costs()).toEqual(["Tee, M", "Mug", "Cap, SKU CAP"]);
    await click("Save changes");
    expect(costs()).toEqual(["Cap, SKU CAP"]);
  });

  it("shows everything when no cost is missing", async () => {
    await open([MUG]);
    expect(missingFilter()).toMatchObject({ checked: false, disabled: true });
    expect(costs()).toEqual(["Mug"]);
  });

  it("a search hides edits without dropping them", async () => {
    await open([TEE_M, CAP]);
    await type(cost("Tee, M"), "7");
    await type(box("Search products"), " CAP ");
    expect(costs()).toEqual(["Cap, SKU CAP"]);
    expect(text()).toContain("1 unsaved product, 1 hidden by your search");
    await click("Save changes");
    expect(saves[0]!.items.map((sent) => sent.itemKey)).toEqual(["v:1"]);
    await type(box("Search products"), "zzz");
    expect(text()).toContain("No product matches");
  });

  it("Enter moves to the next visible cost box", async () => {
    await open([TEE_M, MUG, CAP]);
    await act(async () => cost("Tee, M")!.focus());
    await press("Enter");
    expect(document.activeElement).toBe(cost("Cap, SKU CAP"));
    await press("Enter");
    expect(document.activeElement).toBe(cost("Cap, SKU CAP"));
  });
});

describe("the GST rate filter", () => {
  const rateFilter = () => box("Missing GST rate") as unknown as HTMLInputElement | null;
  const RATED = item("v:9", "Rated", { rateBps: 0 });

  it("shows products without a rate, with their number, and keeps edited rows in view", async () => {
    await open([TEE_XL, MUG, RATED]);
    expect(rateFilter()!.checked).toBe(false);
    expect(rateFilter()!.closest("label")!.textContent).toBe("Missing GST rate 1");
    await showAll();
    await act(async () => rateFilter()!.click());
    expect(costs()).toEqual(["TEE, XL"]);
    await type(box("GST rate for TEE, XL"), "5");
    await leave();
    expect(costs()).toEqual(["TEE, XL"]);
    await click("Save changes");
    expect(rateFilter()!.checked).toBe(false);
    expect(rateFilter()!.disabled).toBe(true);
    expect(costs()).toHaveLength(3);
  });

  it("with both filters on, shows whatever misses either", async () => {
    await open([TEE_XL, MUG, RATED]);
    await act(async () => rateFilter()!.click());
    expect(costs()).toEqual(["TEE, XL", "Rated"]);
  });

  it("a link opens the page with its own filter on", async () => {
    navigation.query = "missing=rate";
    await open([TEE_XL, MUG, RATED]);
    expect([rateFilter()!.checked, missingFilter().checked]).toEqual([true, false]);
    expect(costs()).toEqual(["TEE, XL"]);
    // Another link followed on the page itself.
    navigation.query = "missing=cost";
    await open([TEE_XL, MUG, RATED]);
    expect([rateFilter()!.checked, missingFilter().checked]).toEqual([false, true]);
    expect(costs()).toEqual(["Rated"]);
  });

  it("is only for registered sellers without a default rate", async () => {
    gst = { needsItemRates: false };
    navigation.query = "missing=rate";
    await open([TEE_XL, MUG]);
    expect(rateFilter()).toBeNull();
    expect(costs()).toHaveLength(2);
  });
});

describe("keeping edits", () => {
  it("a background refetch does not overwrite them, even when the product is gone", async () => {
    await open([TEE_M, CAP]);
    await type(cost("Tee, M"), "7");
    server = [{ ...TEE_M, unitCostPaise: 700 }, { ...CAP, orders: 99 }];
    await act(async () => client.invalidateQueries());
    await settle();
    expect(cost("Tee, M")!.value).toBe("7");
    expect(text()).toContain("99");
    expect(missingFilter().checked).toBe(true);
    server = [CAP];
    await act(async () => client.invalidateQueries());
    await settle();
    expect(cost("Tee, M")!.value).toBe("7");
    await click("Save changes");
    expect(saves[0]!.items).toMatchObject([{ itemKey: "v:1", unitCostPaise: 700 }]);
  });

  it("warns before the tab closes only while something is unsaved", async () => {
    await open([TEE_M]);
    expect(wouldWarn()).toBe(false);
    await type(cost("Tee, M"), "x");
    expect(wouldWarn()).toBe(true);
    await type(cost("Tee, M"), "7");
    await click("Save changes");
    expect(wouldWarn()).toBe(false);
  });

  it("typing in one row does not draw the others again", async () => {
    let draws = 0;
    const watched = { ...CAP, get orders() { draws += 1; return 3; } };
    const items = [TEE_M, watched];
    await act(async () => root.render(<QueryClientProvider client={client}><ItemCostTable owner="user-1:org-1" items={items} registered={false} needsRates={false} readOnly={false} /></QueryClientProvider>));
    const before = draws;
    expect(before).toBeGreaterThan(0);
    await type(cost("Tee, M"), "7");
    await type(cost("Tee, M"), "75");
    expect(draws).toBe(before);
  });
});

describe("states", () => {
  it("a lapsed add-on can only look", async () => {
    await act(async () => root.render(<QueryClientProvider client={client}><ItemCostTable owner="user-1:org-1" items={[TEE_M, TEE_L, MUG]} registered={false} needsRates={false} readOnly /></QueryClientProvider>));
    await showAll();
    const inputs = [...costs().map(cost), box("GST rate for Mug"), box("HSN for Mug")];
    expect(inputs).toHaveLength(5);
    for (const input of inputs) expect(input!.disabled).toBe(true);
    expect(find("Paste from Excel")!.disabled).toBe(true);
    expect(find("Same cost for all variants of Tee, M")).toBeUndefined();
  });

  it("says when nothing was shipped", async () => {
    await open([]);
    expect(text()).toContain("Nothing shipped in the last 90 days");
    expect(costs()).toEqual([]);
  });

  it("shows a failed load with a way to retry", async () => {
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (path: string) => { if (path === "/api/v1/me") return me; throw new Error("The server is busy."); });
    await open([CAP]);
    expect(document.querySelector("[role=alert]")!.textContent).toContain("The server is busy.");
    expect(text()).not.toContain("Nothing shipped");
    api.mockImplementation(answer);
    await click("Try again");
    expect(costs()).toEqual(["Cap, SKU CAP"]);
  });
});

describe("while a save runs", () => {
  it("a value put back is still an unsaved edit afterwards", async () => {
    await open([MUG]);
    const finish = holdSaves();
    await type(cost("Mug"), "500");
    await type(box("GST rate for Mug"), "5");
    await type(box("HSN for Mug"), "6911");
    await click("Save changes");
    await click("Save");
    await type(cost("Mug"), "50");
    await type(box("GST rate for Mug"), "18");
    await type(box("HSN for Mug"), "6912");
    await leave();
    await finish();
    expect(saves[0]!.items).toMatchObject([{ unitCostPaise: 50000, rateBps: 500, hsnSac: "6911" }]);
    expect([cost("Mug")!.value, box("GST rate for Mug")!.value, box("HSN for Mug")!.value]).toEqual(["50", "18", "6912"]);
    expect(text()).toContain("1 unsaved product");
    await click("Save changes");
    await click("Save");
    await finish();
    expect(saves[1]!.items).toMatchObject([{ unitCostPaise: 5000, rateBps: 1800, hsnSac: "6912" }]);
    expect(text()).not.toContain("unsaved");
  });

  it("a value put back is dropped when the save failed and the old value is still stored", async () => {
    await open([MUG]);
    const finish = holdSaves();
    onSave = () => { throw new Error("Network problem."); };
    await type(box("HSN for Mug"), "6911");
    await click("Save changes");
    await type(box("HSN for Mug"), "6912");
    await leave();
    await finish();
    expect(text()).not.toContain("unsaved");
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Network problem.");
  });

  it("a value put back stays when the failed save was stored after all", async () => {
    await open([MUG]);
    const finish = holdSaves();
    onSave = () => { server = [{ ...MUG, hsnSac: "6911" }]; throw new Error("Network problem."); };
    await type(box("HSN for Mug"), "6911");
    await click("Save changes");
    await type(box("HSN for Mug"), "6912");
    await leave();
    await finish();
    expect(box("HSN for Mug")!.value).toBe("6912");
    expect(text()).toContain("1 unsaved product");
  });

  it("keeps everything unsaved when it cannot find out what is stored", async () => {
    await open([MUG]);
    const answer = api.getMockImplementation()!;
    await type(box("HSN for Mug"), "6911");
    const finish = holdSaves();
    await click("Save changes");
    await type(box("HSN for Mug"), "6912");
    await leave();
    api.mockImplementation(async (path: string) => { if (path === "/api/v1/me") return me; throw new Error("Offline."); });
    onSave = () => { throw new Error("Offline."); };
    await finish();
    expect(document.querySelector("[role=alert]")!.textContent).toBe("Offline.");
    expect(text()).toContain("1 unsaved product");
    api.mockImplementation(answer);
    onSave = () => undefined;
    await click("Save changes");
    expect(saves.at(-1)!.items).toMatchObject([{ hsnSac: "6912" }]);
    expect(text()).not.toContain("unsaved");
  });

  it("an older list that arrives late does not overwrite saved values", async () => {
    const many = Array.from({ length: 501 }, (_, i) => item(`s:p${i}`, `P${i}`, { sku: `P${i}` }));
    await open(many);
    await showAll();
    await click("Paste from Excel");
    await type(document.querySelector("textarea"), many.map((row) => `${row.sku}\t10`).join("\n"));
    await click("Fill 501 products");
    let old = () => undefined as void;
    api.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { old = resolve; }); return { items: many }; });
    await act(async () => { void client.invalidateQueries({ queryKey: ["ai-accountant", "items"] }); });
    const finish = holdSaves();
    await click("Save changes");
    await finish();
    await act(async () => old());
    await settle();
    expect(cost("P0, SKU P0")!.value).toBe("10");
    await finish();
  }, 30_000);
});

describe("leaving the page", () => {
  it("keeps edits for the way back, says so once and still warns before the tab closes", async () => {
    await open([TEE_M, CAP]);
    await type(cost("Tee, M"), "75");
    await type(cost("Cap, SKU CAP"), "x");
    await goAway();
    expect(toast.warning.mock.calls).toEqual([["2 products are not saved yet. Come back to this page to save them.", { id: expect.any(String) }]]);
    expect(wouldWarn()).toBe(true);
    toast.dismiss.mockReset();
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("75");
    await open([TEE_M, CAP]);
    expect([cost("Tee, M")!.value, cost("Cap, SKU CAP")!.value]).toEqual(["75", "x"]);
    expect(text()).toContain("2 unsaved products");
    // It is out of date now.
    expect(toast.dismiss).toHaveBeenCalledWith((toast.warning.mock.calls[0]![1] as { id: string }).id);
  });

  it("says nothing when everything is saved", async () => {
    await open([TEE_M]);
    await goAway();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(wouldWarn()).toBe(false);
  });

  it("a running save goes on, and a part that fails is there on return", async () => {
    const many = Array.from({ length: 510 }, (_, i) => item(`s:p${i}`, `P${i}`, { sku: `P${i}` }));
    await open(many);
    await click("Paste from Excel");
    await type(document.querySelector("textarea"), many.map((row) => `${row.sku}\t10`).join("\n"));
    await click("Fill 510 products");
    const finish = holdSaves();
    onSave = (_save, call) => { if (call === 2) throw new Error("Network problem."); };
    await click("Save changes");
    await goAway();
    await finish();
    await finish();
    expect(toast.error).toHaveBeenCalledWith("Saved 500 of 510 products. The rest are still here. Network problem.");
    expect(wouldWarn()).toBe(true);
    await open(server);
    expect(text()).toContain("10 unsaved products");
    expect(document.querySelector("[role=alert]")!.textContent).toContain("Network problem.");
    expect(costs()).toHaveLength(10);
  }, 30_000);

  it("a running save that finishes elsewhere leaves nothing behind", async () => {
    await open([TEE_M]);
    const finish = holdSaves();
    await type(cost("Tee, M"), "75");
    await click("Save changes");
    await goAway();
    expect(toast.warning).not.toHaveBeenCalled();
    await finish();
    expect(toast.success).toHaveBeenCalledWith("Saved. Your books are updating.");
    expect(wouldWarn()).toBe(false);
  });

  it("a save that finishes elsewhere says what is still not saved", async () => {
    await open([TEE_M, TEE_L, CAP]);
    const finish = holdSaves();
    await type(cost("Tee, M"), "75");
    await type(cost("Cap, SKU CAP"), "x");
    await click("Save changes");
    await type(cost("tee, L"), "80");
    await goAway();
    await finish();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning.mock.calls).toEqual([["Saved. Your books are updating. 2 products are still not saved. Go back to Products & costs to save them."]]);
  });

  it("a save that fails elsewhere counts the rows outside it too", async () => {
    await open([TEE_M, CAP]);
    const finish = holdSaves();
    onSave = () => { throw new Error("Network problem."); };
    await type(cost("Tee, M"), "75");
    await type(cost("Cap, SKU CAP"), "x");
    await click("Save changes");
    await goAway();
    await finish();
    expect(toast.error.mock.calls).toEqual([["Network problem. 2 products are still not saved. Go back to Products & costs to save them."]]);
  });

  it("someone who stayed on the page sees the count there, not in the message", async () => {
    await open([TEE_M, CAP]);
    await type(cost("Tee, M"), "75");
    await type(cost("Cap, SKU CAP"), "x");
    await click("Save changes");
    expect(toast.success).toHaveBeenCalledWith("Saved. Your books are updating.");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("another workspace or account never sees the edits", async () => {
    await open([TEE_M]);
    await type(cost("Tee, M"), "75");
    await goAway();
    for (const other of [{ user: { id: "user-1" }, organization: { id: "org-2" } }, { user: { id: "user-2" }, organization: { id: "org-1" } }]) {
      me = { ...me, ...other };
      client.clear();
      await open([TEE_M]);
      expect(cost("Tee, M")!.value).toBe("");
      expect(text()).not.toContain("unsaved");
      await goAway();
    }
  });

  it("a switch between two parts refuses the second and keeps its edits out of the new workspace", async () => {
    const many = Array.from({ length: 510 }, (_, i) => item(`s:p${i}`, `P${i}`, { sku: `P${i}` }));
    await open(many);
    await click("Paste from Excel");
    await type(document.querySelector("textarea"), many.map((row) => `${row.sku}\t10`).join("\n"));
    await click("Fill 510 products");
    const finish = holdSaves();
    await click("Save changes");
    expect(saves).toEqual([]);
    await finish();
    // The new workspace sells the same SKUs and already has these very costs.
    me = { ...me, organization: { id: "org-2" } };
    server = many.map((row) => ({ ...row, unitCostPaise: 1000 }));
    await finish();
    expect(saves).toHaveLength(1);
    expect(saves[0]!.items).toHaveLength(500);
    const message = "Saved 500 of 510 products. The rest are still here. You are signed in to a different workspace now.";
    expect(document.querySelector("[role=alert]")!.textContent).toBe(message);
    expect(text()).toContain("10 unsaved products");

    await goAway();
    client.clear();
    await open(server);
    expect(text()).not.toContain("unsaved");
    expect(document.querySelector("[role=alert]")).toBeNull();
  }, 30_000);

  it("saves nothing when another tab changed the workspace", async () => {
    await open([TEE_M]);
    await type(cost("Tee, M"), "75");
    me = { ...me, organization: { id: "org-2" } };
    await click("Save changes");
    expect(saves).toEqual([]);
    expect(document.querySelector("[role=alert]")!.textContent).toBe("You are signed in to a different workspace now. Nothing was saved.");
    expect(cost("Tee, M")!.value).toBe("75");
  });

  it("a refused save is never reported as saved, even when its value was put back", async () => {
    await open([MUG]);
    const finish = holdSaves();
    await type(box("HSN for Mug"), "6911");
    await click("Save changes");
    await type(box("HSN for Mug"), "6912");
    await leave();
    me = { ...me, organization: { id: "org-2" } };
    await finish();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("You are signed in to a different workspace now. Nothing was saved.");
  });

  it("does not take another workspace's list for its own after a failed save", async () => {
    await open([TEE_M]);
    await type(cost("Tee, M"), "75");
    onSave = () => {
      me = { ...me, organization: { id: "org-2" } };
      server = [{ ...TEE_M, unitCostPaise: 7500 }];
      throw new Error("Network problem.");
    };
    await click("Save changes");
    expect(toast.success).not.toHaveBeenCalled();
    expect(text()).toContain("1 unsaved product");
  });

  it("signing out clears the edits before the next page loads", async () => {
    await open([TEE_M]);
    await type(cost("Tee, M"), "75");
    let warned = true;
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => { warned = wouldWarn(); });
    await act(async () => signOutTo("/login"));
    assign.mockRestore();
    expect(warned).toBe(false);
    expect(cost("Tee, M")!.value).toBe("");
  });
});

describe("discarding", () => {
  it("drops one product's edits at once", async () => {
    await open([MUG]);
    expect(find("Discard changes")).toBeUndefined();
    await type(cost("Mug"), "x");
    await type(box("HSN for Mug"), "6911");
    await click("Discard changes");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect([cost("Mug")!.value, box("HSN for Mug")!.value]).toEqual(["50", "6912"]);
    expect(find("Discard changes")).toBeUndefined();
    expect(wouldWarn()).toBe(false);
  });

  it("asks first for more than one, counting products hidden by a search", async () => {
    await open([TEE_M, CAP]);
    await type(cost("Tee, M"), "75");
    await type(cost("Cap, SKU CAP"), "20");
    await type(box("Search products"), "cap");
    await click("Discard changes");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("Discard changes to 2 products?");
    await click("Keep changes");
    expect(text()).toContain("2 unsaved products");
    await click("Discard changes");
    await click("Discard");
    expect(text()).not.toContain("unsaved");
    await type(box("Search products"), "");
    expect([cost("Tee, M")!.value, cost("Cap, SKU CAP")!.value]).toEqual(["", ""]);
    expect(saves).toEqual([]);
  });

  it("is not possible while a save runs, and clears a failure", async () => {
    await open([TEE_M]);
    const finish = holdSaves();
    onSave = () => { throw new Error("Network problem."); };
    await type(cost("Tee, M"), "75");
    await click("Save changes");
    expect(find("Discard changes")!.disabled).toBe(true);
    await finish();
    expect(document.querySelector("[role=alert]")!.textContent).toBe("Network problem.");
    await click("Discard changes");
    expect(document.querySelector("[role=alert]")).toBeNull();
  });
});

describe("smaller things", () => {
  it("the note about a restored cost stays while only missing costs are shown", async () => {
    await open([TEE_M, MUG]);
    await showAll();
    await type(cost("Mug"), "60");
    await showAll();
    await type(cost("Mug"), "");
    await leave();
    expect(costs()).toEqual(["Tee, M", "Mug"]);
    expect(cost("Mug")!.value).toBe("50");
    expect(text()).toContain("A cost can be changed but not removed.");
  });

  it("the filter never switches itself on", async () => {
    await open([TEE_M, MUG]);
    await type(cost("Tee, M"), "75");
    await click("Save changes");
    expect(missingFilter().checked).toBe(false);
    server = [...server, CAP];
    await act(async () => client.invalidateQueries());
    await settle();
    expect(missingFilter()).toMatchObject({ checked: false, disabled: false });
    expect(costs()).toHaveLength(3);
  });

  it("after a failure the question starts with the choice made before, until a save succeeds", async () => {
    const chosen = () => all<HTMLInputElement>("input[type=radio]").findIndex((choice) => choice.checked);
    await open([MUG]);
    await type(cost("Mug"), "60");
    onSave = () => { throw new Error("Network problem."); };
    await click("Save changes");
    await act(async () => all<HTMLInputElement>("input[type=radio]")[1]!.click());
    await click("Save");
    await click("Save changes");
    expect(chosen()).toBe(1);
    onSave = () => undefined;
    await click("Save");
    await type(cost("Mug"), "70");
    await click("Save changes");
    expect(chosen()).toBe(0);
  });

  it("someone without edit access can only look, and is told why", async () => {
    me = { ...me, role: "MANAGER", permissions: ["accounting.read"] };
    await open([TEE_M]);
    expect(cost("Tee, M")!.disabled).toBe(true);
    expect(text()).toContain("You can see costs but not change them.");
    me = { ...me, permissions: ["accounting.read", "accounting.write"] };
    client.clear();
    await goAway();
    await open([TEE_M]);
    expect(cost("Tee, M")!.disabled).toBe(false);
    expect(text()).not.toContain("not change them");
  });
});
