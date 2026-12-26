// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InstagramPage } from "@/components/instagram/instagram-page";
import { ApiError } from "@/lib/hooks/use-api";
import { permissionsFor } from "@/lib/permissions/rbac";
import type { MemberRole } from "@/types/domain";

/** The whole tab on a pretend server. */
const state = vi.hoisted(() => ({
  me: {} as unknown,
  view: {} as Record<string, unknown> & { connection: Record<string, unknown> },
  stories: {} as Record<string, unknown> & { stories: Array<Record<string, unknown>> | null },
  calls: [] as string[],
  bodies: [] as Array<Record<string, unknown>>,
  /** Answers instead of the pretend server. Undefined leaves it to the server. */
  answer: null as null | ((call: string) => unknown),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signOut: async () => ({ error: null }) } }) }));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/dashboard/integrations/instagram",
    useSearchParams: () => {
      const search = useSyncExternalStore((change) => (window.addEventListener("address", change), () => window.removeEventListener("address", change)), () => window.location.search);
      return new URLSearchParams(search);
    },
  };
});
const SAREE = "30000000-0000-4000-8000-000000000001";
const KURTA = "30000000-0000-4000-8000-000000000002";
const PRODUCTS = [
  { id: SAREE, cardId: SAREE, name: "Green Saree", price: "₹1,499", state: "for_sale" },
  { id: KURTA, cardId: KURTA, name: "Kurta", price: "₹650", state: "sold_out" },
];
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async (path: string, init?: RequestInit) => {
    const [address, query = ""] = path.replace("/api/v1/", "").split("?");
    const call = `${init?.method ?? "GET"} ${address}`;
    state.calls.push(call);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) state.bodies.push(body);
    const own = await state.answer?.(call);
    if (own !== undefined) return own;
    if (call === "GET me") return state.me;
    if (call === "GET instagram") return state.view;
    if (call === "PATCH instagram/settings") return (state.view = { ...state.view, connection: { ...state.view.connection, ...body } });
    if (call === "GET instagram/stats") return { chats: 0, taps: 0, orders: 0, sales: 0 };
    if (call === "GET instagram/stories") return state.stories;
    if (call === "PUT instagram/stories/link") {
      const products = PRODUCTS.filter(({ id }) => body.productIds.includes(id));
      state.stories = { ...state.stories, stories: state.stories.stories!.map((story) => (story.id === body.storyId ? { ...story, products } : story)) };
      return { products };
    }
    if (call === "PUT instagram/stories/mention") {
      state.stories = { ...state.stories, mention: body };
      return body;
    }
    const wanted = new URLSearchParams(query).get("ids") ?? "";
    if (call === "GET products") return { items: PRODUCTS.map((product) => ({ ...product, sku: product.name, imageUrls: [], active: true, storeVisible: true })), total: 2 };
    if (address.endsWith("product-summaries")) return PRODUCTS.filter(({ id }) => wanted.includes(id)).map(({ id, name }) => ({ id, name, sku: null, imageUrl: null, visible: true, missing: false }));
    throw new Error(`No sample for ${call}`);
  },
}));

const HOUR = 60 * 60_000;
const story = (id: string, hoursAgo: number, over: Record<string, unknown> = {}) => ({
  id, permalink: `https://www.instagram.com/stories/aurimo/${id}/`, thumbnailUrl: `https://cdn.test/${id}.jpg`, postedAt: new Date(Date.now() - hoursAgo * HOUR).toISOString(), products: [], ...over,
});
const COUPON = { id: "50000000-0000-4000-8000-000000000001", code: "ONAM10", text: "Coupon ONAM10: 10% off (first order only)" };

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
async function settle() {
  for (let quiet = 0; quiet < 3; quiet++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
    if (client.isFetching() || client.isMutating()) quiet = -1;
  }
}
async function show(search = "tab=stories") {
  window.history.replaceState(null, "", `/dashboard/integrations/instagram?${search}`);
  await act(async () => root.render(<QueryClientProvider client={client}><InstagramPage /></QueryClientProvider>));
  await settle();
}
const text = () => document.body.textContent ?? "";
const all = <T extends Element = HTMLElement>(selector: string) => [...document.body.querySelectorAll<T>(selector)];
const button = (name: string) => all<HTMLButtonElement>("button").find((item) => (item.getAttribute("aria-label") ?? item.textContent) === name);
async function press(name: string) {
  const found = button(name);
  if (!found) throw new Error(`No button "${name}"`);
  await act(async () => found.click());
  await settle();
}
const labelled = (label: string) => all("label").find((item) => item.textContent?.startsWith(label))!;
const field = (label: string) => document.getElementById(all<HTMLLabelElement>("label").find((item) => item.textContent === label)!.htmlFor) as HTMLTextAreaElement;
async function choose(label: string) {
  await act(async () => labelled(label).querySelector("input")!.click());
  await settle();
}
async function type(label: string, value: string) {
  const element = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openTab(name: string) {
  const tab = all('[role="tab"]').find((item) => item.textContent === name)!;
  await act(async () => void tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
  await settle();
}
const preview = () => document.querySelector('[aria-label="Preview of the DM"] p')!.textContent;
const items = () => all('[aria-label="Your live stories"] > li');

const signIn = (role: MemberRole) => (state.me = { user: { id: "u", email: "a@b.c", fullName: "Asha" }, role, permissions: permissionsFor(role), organization: { id: "o", name: "Shop", slug: "shop" }, instagram: { open: true, connected: true } });
const original = { push: window.history.pushState, replace: window.history.replaceState };
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.pushState = (...args) => (original.push.apply(window.history, args), void window.dispatchEvent(new Event("address")));
  window.history.replaceState = (...args) => (original.replace.apply(window.history, args), void window.dispatchEvent(new Event("address")));
  Object.assign(state, {
    view: { connection: { status: "CONNECTED", username: "aurimo", aiOn: true, commentsOn: false, storiesOn: true, pauseReason: null, tone: "friendly", shopFacts: "", couponIds: [] }, freeReplies: { left: 80, total: 100 }, storeProblem: null, billing: "credits", replyPrice: null },
    stories: { stories: [story("s2", 1), story("s1", 21, { products: [PRODUCTS[0]] })], storiesError: null, mention: null, coupons: [COUPON], repliesWaitUntil: null },
    calls: [], bodies: [], answer: null,
  });
  signIn("OWNER");
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Object.assign(window.history, { pushState: original.push, replaceState: original.replace });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("turns story replies on and off", async () => {
  await show();
  const flip = async () => {
    await act(async () => all('[role="switch"]').find((item) => item.id === "instagram-stories")!.click());
    await settle();
  };
  expect(text()).toContain("On. ");
  await flip();
  expect(state.bodies).toEqual([{ storiesOn: false }]);
  expect(text()).toContain("Off. No linked products and no thank-you messages are sent.");
  expect(state.view.connection.commentsOn).toBe(false);
  await flip();
  expect(state.bodies.at(-1)).toEqual({ storiesOn: true });
});

it("shows the live stories with the time left, and says how it works", async () => {
  await show();
  expect(items()).toHaveLength(2);
  expect(items()[0].textContent).toContain("Ends in 23 hours");
  expect(items()[0].textContent).toContain("No linked products");
  expect(items()[1].textContent).toContain("Ends in 3 hours");
  expect(items()[1].textContent).toContain("Green Saree");
  expect(text()).toContain("A story lasts 24 hours.");
  expect(text()).toContain("for that one story");
  expect(text()).toContain("“Thank you!”");
  // The picture says nothing to a screen reader, so the item has a name.
  expect(items().every((item) => item.querySelector("h4, h3")?.textContent)).toBe(true);
});

it("links products to a story and takes them away", async () => {
  await show();
  await press("Link products to the story of " + items()[0].querySelector("time")!.textContent);
  await choose("Green Saree");
  await press("Save products");
  expect(state.bodies).toEqual([{ storyId: "s2", productIds: [SAREE] }]);
  expect(items()[0].textContent).toContain("Green Saree");
  expect(button("Save products")).toBeUndefined();
  await press("Change products of the story of " + items()[1].querySelector("time")!.textContent);
  await press("Remove Green Saree");
  await press("Save products");
  expect(state.bodies.at(-1)).toEqual({ storyId: "s1", productIds: [] });
  expect(items()[1].textContent).toContain("No linked products");
});

it("keeps the chosen products when saving fails or the list loads again", async () => {
  await show();
  state.answer = (call) => {
    if (call.startsWith("PUT")) throw new ApiError("This story is not live any more. Load your stories again.", 409);
  };
  await press("Link products to the story of " + items()[0].querySelector("time")!.textContent);
  await choose("Kurta");
  await press("Save products");
  expect(items()[0].querySelector('[role="alert"]')!.textContent).toContain("This story is not live any more.");
  state.answer = null;
  await press("Load again");
  expect(labelled("Kurta").querySelector("input")!.checked).toBe(true);
  await press("Save products");
  expect(state.bodies.at(-1)).toEqual({ storyId: "s2", productIds: [KURTA] });
  // Sold out: said at once.
  expect(items()[0].textContent).toContain("Kurta cannot be bought now, so no products are sent.");
});

it("says so when there are no live stories", async () => {
  state.stories.stories = [];
  await show();
  expect(text()).toContain("No live stories");
  expect(text()).toContain("Post a story in Instagram, then link products here.");
  expect(field("Message")).toBeTruthy();
});

it("shows the rest when Instagram cannot be read, and tries again", async () => {
  const live = state.stories.stories;
  Object.assign(state.stories, { stories: null, storiesError: { message: "Instagram did not show your stories just now. Try again in a minute.", reconnect: false } });
  await show();
  expect(text()).toContain("Instagram did not show your stories just now.");
  expect(field("Message")).toBeTruthy();
  state.stories = { ...state.stories, stories: live, storiesError: null };
  await press("Try again");
  expect(items()).toHaveLength(2);
  // A later failure does not take the stories away.
  state.stories = { ...state.stories, stories: null, storiesError: { message: "Instagram asks you to log in again before PostBus can show your stories.", reconnect: true } };
  await press("Load again");
  expect(items()).toHaveLength(2);
  expect(button("Reconnect")).toBeTruthy();
});

it("saves the mention message with a coupon and shows the DM", async () => {
  await show();
  expect(text()).toContain("Nothing is sent until you save a message.");
  await type("Message", "Thanks for the mention!");
  await choose("ONAM10");
  expect(preview()).toBe("Thanks for the mention!\nCoupon ONAM10: 10% off (first order only)");
  await press("Save message");
  expect(state.bodies).toEqual([{ on: true, message: "Thanks for the mention!", couponId: COUPON.id }]);
  expect(text()).not.toContain("Nothing is sent until you save a message.");
  expect(button("Save message")!.disabled).toBe(true);
});

it("keeps the typed message when saving fails, when the page refreshes and when leaving is not wanted", async () => {
  await show();
  await press("Save message");
  expect(text()).toContain("Write the message.");
  await type("Message", "ക".repeat(301));
  await press("Save message");
  expect(text()).toContain("Use at most 300 characters.");
  await type("Message", "Thank you so much");
  state.answer = (call) => {
    if (call.startsWith("PUT")) throw new TypeError("Failed to fetch");
  };
  await press("Save message");
  expect(text()).toContain("PostBus did not answer. Check your internet connection and try again.");
  state.stories = { ...state.stories, mention: { on: true, message: "From another tab", couponId: null } };
  await press("Load again");
  expect(field("Message").value).toBe("Thank you so much");
  await openTab("Chats");
  expect(text()).toContain("Leave without saving?");
  expect(text()).not.toContain("this campaign");
  await press("Stay");
  expect(field("Message").value).toBe("Thank you so much");
  expect(window.location.search).toBe("?tab=stories");
  state.answer = (call) => (call.startsWith("GET instagram/chats") ? { items: [], next: null } : undefined);
  await openTab("Chats");
  await press("Leave");
  expect(window.location.search).toBe("?tab=chats");
  await openTab("Stories");
  expect(field("Message").value).toBe("From another tab");
});

it("shows what the server says about the coupon, and leaves out one that has ended", async () => {
  state.stories.mention = { on: true, message: "Thanks!", couponId: "50000000-0000-4000-8000-000000000009" };
  await show();
  expect(text()).toContain("The coupon you chose does not work now, so it is left out.");
  expect(preview()).toBe("Thanks!");
  state.answer = (call) => {
    if (call.startsWith("PUT")) throw new ApiError("Choose only coupons that are active now.", 422, [{ code: "VALIDATION_ERROR", details: { field: "couponId" } }]);
  };
  await choose("ONAM10");
  await press("Save message");
  expect(text()).toContain("Choose only coupons that are active now.");
});

it("warns when the plan ended, the store cannot sell or Instagram's limit holds", async () => {
  Object.assign(state.view, { storeProblem: "unpublished", connection: { ...state.view.connection, pauseReason: "plan" } });
  state.stories.repliesWaitUntil = "2026-12-25T10:00:00.000Z";
  await show();
  expect(text()).toContain("Story replies are stopped: your PostBus plan has ended");
  expect(text()).toContain("Linked products cannot be sent right now");
  expect(text()).toContain("DMs are waiting until 25 Dec 2026");
  // While it is off, only what is wrong with the shop matters.
  state.view = { ...state.view, connection: { ...state.view.connection, storiesOn: false } };
  await act(async () => void (await client.invalidateQueries({ queryKey: ["instagram"] })));
  await settle();
  expect(text()).not.toContain("DMs are waiting until");
});

it("has no Stories tab for a member who cannot change integrations", async () => {
  signIn("OPERATOR");
  await show();
  expect(all('[role="tab"]').map((tab) => tab.textContent)).toEqual(["Overview", "Campaigns", "Analytics", "Chats"]);
  expect(state.calls).not.toContain("GET instagram/stories");
});
