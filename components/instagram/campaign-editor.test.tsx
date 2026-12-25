// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InstagramPage } from "@/components/instagram/instagram-page";
import { signOutTo } from "@/lib/auth/leave-session";
import { ApiError } from "@/lib/hooks/use-api";
import { permissionsFor } from "@/lib/permissions/rbac";
import { campaignText } from "@/modules/instagram/campaign-text";
import type { MemberRole } from "@/types/domain";

/** The whole tab on a pretend server. The address is the browser's own, as in Next.js. */
const state = vi.hoisted(() => ({
  me: {} as unknown,
  view: {} as Record<string, unknown> & { connection: Record<string, unknown> },
  campaigns: [] as Array<Record<string, unknown>>,
  details: new Map<string, Record<string, unknown>>(),
  calls: [] as string[],
  bodies: [] as Array<Record<string, unknown>>,
  waitUntil: null as string | null,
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
const post = (id: string, over: Record<string, unknown> = {}) => ({
  id, permalink: null, thumbnailUrl: `https://cdn.test/${id}.jpg`, caption: `About ${id}`, isReel: true, postedAt: "2026-12-20T20:00:00Z", missingAt: null, ...over,
});
const POSTS = [post("p1"), post("p2", { caption: null, isReel: false }), post("p3")];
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
    const params = new URLSearchParams(query);
    const call = `${init?.method ?? "GET"} ${address}`;
    state.calls.push(query ? `${call}?${query}` : call);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) state.bodies.push(body);
    const own = await state.answer?.(call);
    if (own !== undefined) return own;
    const [, , id, action] = address.split("/");
    if (call === "GET me") return state.me;
    if (call === "GET instagram") return state.view;
    if (call === "PATCH instagram/settings") return (state.view = { ...state.view, connection: { ...state.view.connection, ...body } });
    if (call === "GET instagram/stats") return { chats: 0, taps: 0, orders: 0, sales: 0 };
    if (call === "GET instagram/media") return params.get("after") ? { posts: [post("p4")], next: null } : { posts: POSTS, next: "more" };
    if (call === "GET instagram/products") return PRODUCTS.filter((product) => params.get("ids")!.includes(product.id));
    if (call === "GET products") return { items: PRODUCTS.map((product) => ({ ...product, sku: product.name, imageUrls: [], active: true, storeVisible: true })), total: 2 };
    if (address.endsWith("product-summaries")) return PRODUCTS.filter((product) => params.get("ids")!.includes(product.id)).map((product) => ({ id: product.id, name: product.name, sku: null, imageUrl: null, visible: true, missing: false }));
    if (call === "GET instagram/campaigns") return { campaigns: params.get("archived") ? state.campaigns.filter((row) => row.archivedAt) : state.campaigns.filter((row) => !row.archivedAt), repliesWaitUntil: state.waitUntil };
    if (call === "POST instagram/campaigns") {
      if (state.details.has(body.id)) throw changed();
      return keep(body);
    }
    if (action === "report") return NO_RESULTS;
    const campaign = state.details.get(id);
    if (!campaign) throw new ApiError("This campaign was not found.", 404);
    if (init?.method === "DELETE") return state.details.delete(id);
    if (["PATCH"].includes(init?.method ?? "") || action === "launch") {
      if (body.updatedAt !== campaign.updatedAt) throw changed();
      if (!action) return keep({ ...campaign, ...body });
    }
    if (action === "launch") {
      state.view = { ...state.view, connection: { ...state.view.connection, commentsOn: true } };
      return keep({ ...campaign, status: "active", launchedAt: "2026-12-20T05:00:00Z" });
    }
    if (action === "pause") return keep({ ...campaign, status: "paused", pausedAt: "2026-12-21T05:00:00Z" });
    if (action === "resume") return keep({ ...campaign, status: "active", pausedAt: null });
    if (action === "end") return keep({ ...campaign, status: "ended", endsAt: "2026-12-21T05:00:00Z" });
    if (action === "archive") return keep({ ...campaign, status: "archived", archivedAt: "2026-12-21T05:00:00Z" });
    return campaign;
  },
}));
const changed = () => new ApiError("This campaign was changed a moment ago. Load it again.", 409, [{ code: "CONFLICT", details: { reason: "changed" } }]);
const broken = () => new ApiError("Something went wrong. Please try again.", 500);
let versions = 0;
/** As the server answers after a change. */
function keep(campaign: Record<string, unknown>) {
  const version = `v${(versions += 1)}`;
  const made = {
    launchedAt: null, pausedAt: null, archivedAt: null, createdAt: version, status: "draft", current: true,
    chosenPosts: Array.isArray(campaign.posts) ? campaign.posts.map((id) => [...POSTS, post("p4"), post("gone", { missingAt: "2026-12-22T05:00:00Z" })].find((item) => item.id === id)) : [],
    chosenProducts: PRODUCTS.filter(({ id }) => ((campaign.products as { ids?: string[] }).ids ?? []).includes(id)),
    ...campaign, updatedAt: version,
  };
  state.details.set(String(campaign.id), made);
  return made;
}
const nobody = { dmed: 0, notConfirmed: 0, answered: 0, tapped: 0, ordered: 0, orders: 0, sales: 0 };
const NO_RESULTS = { funnel: nobody, days: [], posts: [], products: [] };
const input = { name: "Onam sarees", posts: ["p1"], words: ["price"], products: { mode: "pick", ids: [SAREE] }, message: "Here it is", publicReplies: [], startsAt: null, endsAt: null };
const active = { launchedAt: "2026-12-20T05:00:00Z", status: "active" };
const row = (over: Record<string, unknown> = {}) => ({
  id: "c1", connectionId: "x", name: "Onam sarees", posts: ["p1"], launchedAt: "2026-12-20T05:00:00Z", startsAt: null, endsAt: null, pausedAt: null, archivedAt: null, createdAt: "2026-12-19T05:00:00Z",
  status: "active", current: true, products: null, noProducts: { count: 0, lastAt: null }, failed: { count: 0, lastAt: null }, dmed: 214, notConfirmed: 0, answered: 121, tapped: 96, ordered: 18, orders: 18, sales: 26982, ...over,
});

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
async function settle() {
  for (let quiet = 0; quiet < 3; quiet++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
    if (client.isFetching() || client.isMutating()) quiet = -1;
  }
}
async function show(search: string) {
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
const choice = (title: string) => all("label").find((label) => label.textContent?.startsWith(title))!.querySelector("input")!;
async function choose(title: string) {
  await act(async () => choice(title).click());
  await settle();
}
const tile = (name: string) => all<HTMLInputElement>("input[type=checkbox]").find((item) => item.getAttribute("aria-label")?.includes(name))!;
async function tick(element: HTMLInputElement) {
  await act(async () => element.click());
  await settle();
}
const field = (label: string) => {
  const id = all<HTMLLabelElement>("label").find((item) => item.textContent === label)?.htmlFor;
  return (id ? document.getElementById(id) : all("input").find((item) => item.getAttribute("aria-label") === label)) as HTMLInputElement;
};
async function type(label: string, value: string) {
  const element = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const preview = () => document.querySelector('[aria-label="Preview of the DM"] p')!.textContent;
const sentTo = (call: string) => state.calls.filter((made) => made === call).length;
async function fillIn() {
  await type("Campaign name", "Onam sarees");
  await tick(tile("About p1"));
  await tick(all<HTMLInputElement>("label").find((item) => item.textContent?.startsWith("Green Saree"))!.querySelector("input")!);
  await type("Message in the DM", "Here it is");
}

const signIn = (role: MemberRole, organization = "o") => (state.me = { user: { id: "u", email: "a@b.c", fullName: "Asha" }, role, permissions: permissionsFor(role), organization: { id: organization, name: "Shop", slug: "shop" }, instagram: { open: true, connected: true } });
const original = { push: window.history.pushState, replace: window.history.replaceState };
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.pushState = (...args) => (original.push.apply(window.history, args), void window.dispatchEvent(new Event("address")));
  window.history.replaceState = (...args) => (original.replace.apply(window.history, args), void window.dispatchEvent(new Event("address")));
  Object.assign(state, {
    view: { connection: { status: "CONNECTED", username: "aurimo", aiOn: true, commentsOn: true, storiesOn: false, pauseReason: null, tone: "friendly", shopFacts: "", couponIds: [] }, freeReplies: { left: 80, total: 100 }, storeProblem: null, billing: "credits", replyPrice: null },
    campaigns: [], details: new Map(), calls: [], bodies: [], waitUntil: null, answer: null,
  });
  signIn("OWNER");
  window.sessionStorage.clear();
  vi.spyOn(crypto, "randomUUID").mockReturnValue("c-new" as never);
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

it("offers AI choice only when every chosen post has a caption", async () => {
  await show("tab=campaigns&campaign=new");
  expect(choice("Let AI choose").disabled).toBe(true);
  expect(text()).toContain("Choose posts first.");
  await tick(tile("About p1"));
  expect(choice("Let AI choose").disabled).toBe(false);
  await tick(tile("Post, 21 Dec 2026, no caption"));
  expect(choice("Let AI choose").disabled).toBe(true);
  expect(text()).toContain("1 of your chosen posts has no caption");
  await tick(tile("no caption"));
  await choose("Let AI choose");
  expect(preview()).toContain("Green cotton saree - ₹1,499");
  expect(text()).toContain("These are example products.");
  // Chosen first, and the posts changed after.
  await choose("All my posts");
  expect(text()).toContain("Not possible with all posts.");
  await type("Campaign name", "All");
  await type("Message in the DM", "Hello");
  await press("Save as draft");
  expect(text()).toContain("AI cannot choose for these posts.");
  expect(sentTo("POST instagram/campaigns")).toBe(0);
});

it("warns about an overlapping campaign and about AI replies being off", async () => {
  state.view.connection.aiOn = false;
  state.campaigns = [row({ name: "Kurta reel" }), row({ id: "c2", name: "Old draft", status: "draft", launchedAt: null }), row({ id: "c3", name: "Other account", current: false }), row({ id: "c4", name: "Another reel", posts: ["p3"] })];
  await show("tab=campaigns&campaign=new");
  expect(text()).toContain("AI replies are off");
  expect(text()).not.toContain("uses the same posts");
  await tick(tile("About p1"));
  expect(text()).toContain("Another campaign uses the same posts");
  expect(text()).toContain("“Kurta reel”.");
  expect(text()).not.toMatch(/“(Old draft|Other account|Another reel)”/);
  await choose("All my posts");
  expect(text()).toContain("2 other campaigns use the same posts");
});

it("shows the DM exactly as campaignText builds it", async () => {
  await show("tab=campaigns&campaign=new");
  await fillIn();
  const lines = [{ name: "Green Saree", price: "₹1,499", url: "https://www.postbus.in/ig/example-link-001" }];
  expect(preview()).toBe(campaignText({ message: "Here it is", products: lines }));
  // A link that can be opened would be counted as a customer's tap.
  expect(document.querySelector('[aria-label="Preview of the DM"] a')).toBeNull();
  // A sold-out product is left out of the real one too.
  await tick(all<HTMLInputElement>("label").find((item) => item.textContent?.startsWith("Kurta"))!.querySelector("input")!);
  expect(preview()).toBe(campaignText({ message: "Here it is", products: lines }));
  expect(text()).toContain("Kurta is sold out, and left out of the DM");
  const long = "നമസ്കാരം ".repeat(33).trim();
  await type("Message in the DM", long);
  expect(preview()).toBe(campaignText({ message: long, products: lines }));
  expect(text()).toContain(`${long.length} / 300`);
});

it("keeps what was typed when saving fails", async () => {
  state.answer = (call) => {
    if (call === "POST instagram/campaigns") throw new TypeError("Failed to fetch");
  };
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Save as draft");
  expect(text()).toContain("PostBus did not answer. Check your internet connection and try again. What you typed is still here.");
  expect([field("Campaign name").value, field("Message in the DM").value, tile("About p1").checked]).toEqual(["Onam sarees", "Here it is", true]);
  state.answer = null;
  await press("Save as draft");
  expect(window.location.search).toBe("?tab=campaigns&campaign=c-new");
  expect(state.bodies.at(-1)).toEqual({ ...input, words: [], id: "c-new" });
  expect(text()).not.toContain("PostBus did not answer");
});

it("saves once when pressed twice, and keeps what is typed while it is being saved", async () => {
  let finish = () => {};
  state.answer = (call) => (call === "POST instagram/campaigns" ? new Promise((resolve) => (finish = () => resolve(undefined))) : undefined);
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await act(async () => {
    button("Save as draft")!.click();
    button("Save as draft")!.click();
  });
  await type("Message in the DM", "Here it is, with love");
  await act(async () => finish());
  await settle();
  expect(sentTo("POST instagram/campaigns")).toBe(1);
  expect(window.location.search).toContain("campaign=c-new");
  expect(field("Message in the DM").value).toBe("Here it is, with love");
  state.answer = null;
  await press("Save as draft");
  expect(state.bodies.at(-1)).toMatchObject({ message: "Here it is, with love", updatedAt: expect.stringMatching(/^v/) });
});

it("launches a new campaign in one press, and says so when only the draft was saved", async () => {
  state.view.connection.commentsOn = false;
  state.answer = (call) => {
    if (call.endsWith("/launch")) throw new ApiError("Publish your Mini Store before you launch this campaign.", 409, [{ code: "CONFLICT", details: null }]);
  };
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Launch and turn on campaign replies");
  expect(text()).toContain("Saved as a draft, but not launched");
  expect(text()).toContain("Publish your Mini Store before you launch this campaign.");
  expect(window.location.search).toContain("campaign=c-new");
  state.answer = null;
  await press("Launch and turn on campaign replies");
  expect(sentTo("POST instagram/campaigns")).toBe(1);
  expect(sentTo("PATCH instagram/campaigns/c-new")).toBe(1);
  expect(text()).toContain("Changes count for new comments only.");
  expect(button("Launch")).toBeUndefined();
});

const lost = () => new TypeError("Failed to fetch");
/** The server launched it, and the answer is something else. */
const launchedBut = (error: () => Error) => (call: string) => {
  if (!call.endsWith("/launch")) return;
  keep({ ...state.details.get("c-new")!, ...active });
  throw error();
};

it.each([["the answer was lost", lost], ["the server failed after it", broken]])("takes a launch as done when %s", async (_, error) => {
  state.answer = launchedBut(error);
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Launch");
  expect(text()).not.toMatch(/not launched/i);
  expect(button("Pause")).toBeDefined();
});

it("says that it was launched while campaign replies stayed off", async () => {
  state.view.connection.commentsOn = false;
  state.answer = launchedBut(broken);
  const done = vi.spyOn(toast, "success");
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Launch and turn on campaign replies");
  expect(text()).toContain("Launched, but campaign replies are off");
  expect(text()).not.toContain("not launched");
  expect(done).not.toHaveBeenCalledWith("Campaign launched.");
  await press("Turn on");
  expect(state.bodies.at(-1)).toEqual({ commentsOn: true });
  expect(text()).not.toContain("replies are off");
});

it("does not guess when it cannot check whether it was launched", async () => {
  const launch = launchedBut(broken);
  state.answer = (call) => {
    if (call === "GET instagram/campaigns/c-new") throw lost();
    return launch(call);
  };
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Launch");
  expect(text()).toContain("We could not check whether it was launched. Open the campaign again before you press Launch.");
  expect(text()).not.toMatch(/not launched/i);
  expect(text()).toContain("Launch not confirmed");
  expect(button("Delete draft")).toBeUndefined();
  state.answer = null;
  await press("Check again");
  expect(text()).not.toContain("Launch not confirmed");
  expect(text()).not.toContain("could not check");
  expect(button("Pause")).toBeDefined();
});

it("launches the version that was saved", async () => {
  await show("tab=campaigns&campaign=new");
  await fillIn();
  let savedAs: unknown;
  state.answer = (call) => {
    if (call.endsWith("/launch")) savedAs = state.details.get("c-new")!.updatedAt;
  };
  await press("Launch");
  expect(state.bodies.at(-1)).toEqual({ updatedAt: savedAs });
});

it("says that a scheduled campaign starts at once, and refuses a start that has passed", async () => {
  keep({ id: "c1", ...input, ...active, status: "scheduled", startsAt: "2099-01-01T04:30:45.123Z" });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Start (India time)", "2020-01-01T10:00");
  await press("Save changes");
  expect(text()).toContain("This time has passed. Choose a later one, or start now.");
  expect(sentTo("PATCH instagram/campaigns/c1")).toBe(0);
  await choose("Start now");
  expect(text()).toContain("DMs begin when you save.");
  await press("Save changes");
  expect(state.bodies.at(-1)).toMatchObject({ startsAt: null });
});

it("pauses at once, but never saves an old text over a newer one", async () => {
  const opened = keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  keep({ id: "c1", ...input, ...active, message: "Theirs" });
  await press("Pause");
  expect(state.details.get("c1")).toMatchObject({ status: "paused", message: "Theirs" });
  expect(text()).toContain("This campaign was changed somewhere else");
  expect(field("Message in the DM").value).toBe("Mine");
  await press("Save changes");
  expect(state.bodies.at(-1)).toMatchObject({ message: "Mine", updatedAt: opened.updatedAt });
  expect(state.details.get("c1")).toMatchObject({ message: "Theirs" });
  // The other button of the same kind.
  await press("Resume");
  await press("Save changes");
  expect(state.details.get("c1")).toMatchObject({ message: "Theirs" });
  await press("Load the newer version");
  expect(field("Message in the DM").value).toBe("Theirs");
  expect(text()).not.toContain("changed somewhere else");
});

it("saves after a pause when nobody changed the text, and shows a newer text when nothing was typed", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  await press("Pause");
  expect(text()).not.toContain("changed somewhere else");
  await press("Save changes");
  expect(state.details.get("c1")).toMatchObject({ message: "Mine", status: "paused" });
  keep({ ...state.details.get("c1")!, message: "Theirs" });
  await press("Resume");
  expect(field("Message in the DM").value).toBe("Theirs");
});

it("finds its own draft when the answer to creating it was lost", async () => {
  let reading = true;
  state.answer = (call) => {
    if (call === "GET instagram/campaigns/c-new" && !reading) throw lost();
    if (call !== "POST instagram/campaigns" || state.details.has("c-new")) return;
    keep(state.bodies.at(-1)!);
    throw lost();
  };
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Save as draft");
  expect(window.location.search).toContain("campaign=c-new");
  expect(text()).not.toContain("Not saved");
  // Not even the check gets through, and the text is changed before the next try.
  state.details.clear();
  reading = false;
  await press("All campaigns");
  await press("New campaign");
  await fillIn();
  await press("Save as draft");
  expect(text()).toContain("We could not check whether it was saved");
  reading = true;
  await type("Message in the DM", "Better");
  await press("Save as draft");
  expect(state.details.size).toBe(1);
  expect(state.details.get("c-new")).toMatchObject({ message: "Better" });
  expect(text()).not.toMatch(/Not saved|could not check|changed somewhere else/);
});

/** A draft that the server has, and this form does not know of. */
async function lostDraft() {
  state.answer = (call) => {
    if (call === "GET instagram/campaigns/c-new") throw lost();
    if (call !== "POST instagram/campaigns") return;
    keep(state.bodies.at(-1)!);
    throw lost();
  };
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Save as draft");
  state.answer = null;
}
const theDraft = () => state.details.get("c-new")!;
const nextId = (id: string) => vi.mocked(crypto.randomUUID).mockReturnValue(id as never);

it.each([
  ["edited", { message: "Theirs" }],
  ["launched", active],
  ["edited and launched", { ...active, message: "Theirs" }],
])("never saves over its own lost draft once someone has %s it", async (_, changes) => {
  await lostDraft();
  const theirs = keep({ ...theDraft(), ...changes });
  await goAway();
  await show("tab=campaigns&campaign=new");
  await press("Use them");
  await type("Message in the DM", "Mine");
  await press("Save as draft");
  expect(theDraft()).toBe(theirs);
  expect(text()).toContain("This campaign was changed somewhere else");
  expect(field("Message in the DM").value).toBe("Mine");
  nextId("c-second");
  await press("Save as a new campaign");
  expect(theDraft()).toBe(theirs);
  expect(state.details.get("c-second")).toMatchObject({ message: "Mine", launchedAt: null });
  expect(window.location.search).toContain("campaign=c-second");
  expect(text()).not.toContain("changed somewhere else");
});

it("can load the newer version of its own lost draft", async () => {
  await lostDraft();
  keep({ ...theDraft(), message: "Theirs" });
  await type("Message in the DM", "Mine");
  await press("Save as draft");
  await press("Load the newer version");
  expect(field("Message in the DM").value).toBe("Theirs");
  expect(window.location.search).toContain("campaign=c-new");
  expect(button("Save as a new campaign")).toBeUndefined();
  await type("Message in the DM", "Both");
  await press("Save as draft");
  expect(theDraft()).toMatchObject({ message: "Both" });
  await goAway();
  await show("tab=campaigns&campaign=new");
  expect(text()).not.toContain("were not saved");
});

it.each([
  ["archived", { ...active, status: "archived", archivedAt: "2026-12-22T05:00:00Z" }],
  ["ended", { ...active, status: "ended", endsAt: "2026-12-21T05:00:00Z" }],
])("makes a new campaign when its lost draft was %s", async (_, changes) => {
  await lostDraft();
  const theirs = keep({ ...theDraft(), ...changes });
  nextId("c-second");
  await press("Save as draft");
  expect(theDraft()).toBe(theirs);
  expect(state.details.get("c-second")).toMatchObject({ message: "Here it is", launchedAt: null });
  expect(window.location.search).toContain("campaign=c-second");
});

it("goes on with its own lost draft while nobody touched it, also after a second lost answer", async () => {
  await lostDraft();
  let lose = true;
  state.answer = (call) => {
    if (call === "GET instagram/campaigns/c-new" && !lose) throw lost();
    if (call !== "PATCH instagram/campaigns/c-new" || !lose) return;
    lose = false;
    keep({ ...theDraft(), ...state.bodies.at(-1), createdAt: theDraft().createdAt });
    throw lost();
  };
  await type("Message in the DM", "Second");
  await press("Save as draft");
  expect(text()).toContain("We could not check whether it was saved");
  state.answer = null;
  await type("Message in the DM", "Third");
  await press("Save as draft");
  expect(state.details.size).toBe(1);
  expect(theDraft()).toMatchObject({ message: "Third" });
  expect(text()).not.toMatch(/changed somewhere else|could not check/);
});

it("does not put changes live that were meant for a draft", async () => {
  const draft = keep({ id: "c1", ...input });
  await show("tab=campaigns&campaign=c1");
  await type("Message in the DM", "Mine");
  keep({ ...draft, ...active });
  await press("Save as draft");
  expect(state.details.get("c1")).toMatchObject({ message: "Here it is", status: "active" });
  expect(text()).toContain("This campaign was changed somewhere else");
});

it("does not say that a campaign was launched when it is paused", async () => {
  state.answer = (call) => {
    if (!call.endsWith("/launch")) return;
    keep({ ...theDraft(), ...active, status: "paused", pausedAt: "2026-12-21T05:00:00Z" });
    throw lost();
  };
  const done = vi.spyOn(toast, "success");
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Launch");
  expect(done).not.toHaveBeenCalledWith("Campaign launched.");
  expect(done).toHaveBeenCalledWith("Saved. This campaign is paused.");
  expect(text()).toContain("This campaign is paused");
});

it("says that a change to a live campaign may be saved when it cannot check", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  state.answer = (call) => {
    if (call.endsWith("campaigns/c1")) throw lost();
  };
  await type("Message in the DM", "Mine");
  await press("Save changes");
  expect(text()).toContain("We could not check whether it was saved");
  expect(text()).toContain("new comments may already get it");
  expect(text()).not.toContain("Not saved");
});

it.each([
  ["an older form", (kept: Record<string, unknown>) => ({ ...kept, form: { name: "Onam", message: "Hi" } })],
  ["a base without its text", (kept: Record<string, unknown>) => ({ ...kept, base: { id: "c1", updatedAt: "v1" } })],
  ["something else", () => 7],
])("does not offer unsaved text that is stored as %s", async (_, change) => {
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await goAway();
  const [key] = Object.keys(window.sessionStorage);
  window.sessionStorage.setItem(key, JSON.stringify(change(JSON.parse(window.sessionStorage.getItem(key)!))));
  await show("tab=campaigns&campaign=new");
  expect(text()).not.toContain("were not saved");
  expect(window.sessionStorage.length).toBe(0);
});

it("does not take the seller's own version for someone else's", async () => {
  const opened = keep({ id: "c1", ...input, ...active });
  let reading = false;
  state.answer = (call) => {
    if (call === "GET instagram/campaigns/c1" && !reading && sentTo("PATCH instagram/campaigns/c1")) throw lost();
    if (call !== "PATCH instagram/campaigns/c1" || state.details.get("c1") !== opened) return;
    keep({ ...opened, message: "Mine" });
    throw lost();
  };
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  await press("Save changes");
  expect(text()).toContain("We could not check whether it was saved");
  reading = true;
  await press("Save changes");
  expect(text()).not.toMatch(/Not saved|changed somewhere else/);
  expect(button("Save changes")!.disabled).toBe(true);
});

/** As router.push does: the screen goes without a question. */
async function goAway() {
  await act(async () => root.render(null));
  client.clear();
}

it("offers what was typed after another page was opened by itself", async () => {
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await goAway();
  await show("tab=campaigns&campaign=new");
  expect(field("Message in the DM").value).toBe("");
  expect(text()).toContain("You have changes that were not saved");
  await press("Use them");
  expect([field("Campaign name").value, field("Message in the DM").value, tile("About p1").checked, choice("Let AI choose").disabled]).toEqual(["Onam sarees", "Here it is", true, false]);
  await press("Save as draft");
  await goAway();
  await show("tab=campaigns&campaign=new");
  expect(text()).not.toContain("were not saved");
  // Agreed to lose them.
  await type("Campaign name", "Other");
  await press("All campaigns");
  await press("Leave");
  await press("New campaign");
  expect(text()).not.toContain("were not saved");
});

it("keeps the conflict check for text that is offered again", async () => {
  const opened = keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  await goAway();
  // Another workspace in the same tab does not see it.
  signIn("OWNER", "other");
  await show("tab=campaigns&campaign=c1&edit=1");
  expect(text()).not.toContain("were not saved");
  await goAway();
  signIn("OWNER");
  keep({ id: "c1", ...input, ...active, message: "Theirs" });
  await show("tab=campaigns&campaign=c1&edit=1");
  await press("Use them");
  expect(field("Message in the DM").value).toBe("Mine");
  expect(text()).toContain("This campaign was changed somewhere else");
  await press("Save changes");
  expect(state.bodies.at(-1)).toMatchObject({ updatedAt: opened.updatedAt });
  expect(state.details.get("c1")).toMatchObject({ message: "Theirs" });
});

it("works without the browser's storage", async () => {
  vi.stubGlobal("sessionStorage", new Proxy({}, { get: () => () => { throw new DOMException("full", "QuotaExceededError"); } }));
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Save as draft");
  expect(window.location.search).toContain("campaign=c-new");
});

it("shows in the editor what stops this campaign", async () => {
  Object.assign(state.view, { storeProblem: "unpublished" });
  state.view.connection.commentsOn = false;
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  expect(text()).toContain("Comments are not answered: campaign replies are off");
  expect(text()).toContain("Your Mini Store is not published.");
  const done = vi.spyOn(toast, "success");
  await press("Pause");
  expect(text()).not.toContain("Your Mini Store is not published.");
  await press("Resume");
  expect(done).toHaveBeenLastCalledWith("Campaign resumed, but campaign replies are off, so it sends no DM.");
  await press("Turn on");
  expect(text()).not.toContain("campaign replies are off");
});

it("reads the campaign again when an action fails", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1");
  state.answer = (call) => {
    if (!call.endsWith("/pause")) return;
    keep({ ...state.details.get("c1")!, status: "ended", endsAt: "2026-12-21T05:00:00Z" });
    throw new ApiError("This campaign has ended. Create a new one instead.", 409);
  };
  await press("Pause");
  expect(text()).toContain("This campaign is over and cannot be changed.");
});

it("says so when the products cannot be loaded", async () => {
  state.answer = (call) => {
    if (call === "GET instagram/products") throw broken();
  };
  keep({ id: "c1", ...input, ...active, chosenProducts: null });
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("The products could not be loaded, so they are missing here.");
  signIn("OPERATOR");
  client.clear();
  await act(async () => root.render(null));
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("The products could not be loaded.");
});

it("leads to the marked fields, also for screen readers, and keeps the focus", async () => {
  keep({ id: "c1", ...input, name: "", posts: ["p4", "gone"], words: [], products: { mode: "pick", ids: [] } });
  await show("tab=campaigns&campaign=c1");
  await type("Campaign name", "x");
  await type("Campaign name", "");
  const [first, second] = all<HTMLInputElement>('[aria-label="Chosen posts"] input');
  first.focus();
  await tick(first);
  expect(document.activeElement).toBe(second);
  await tick(second);
  expect(document.activeElement?.textContent).toContain("0 of 50 chosen");
  await choose("Comments with a word I choose");
  await press("Save as draft");
  expect(text()).toContain("Not saved yet. Fill in the marked fields first.");
  for (const group of ["Posts", "Words", "Products"]) {
    const box = document.querySelector(`[role="radiogroup"][aria-label="${group}"]`)!;
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toMatch(/^(Choose|Add)/);
  }
});

it("offers the newer version after a conflict, and keeps what was typed until then", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  keep({ id: "c1", ...input, ...active, message: "Theirs" });
  await press("Save changes");
  expect(field("Message in the DM").value).toBe("Mine");
  await press("Load the newer version");
  expect(field("Message in the DM").value).toBe("Theirs");
  expect(button("Save changes")!.disabled).toBe(true);
});

it("makes words from commas, Enter and pasted text, and refuses usernames at the field", async () => {
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await choose("Comments with a word I choose");
  await press("Save as draft");
  expect(text()).toContain("Add at least one word, or choose any comment.");
  const words = () => all('[aria-label="Words"] li').map((item) => item.textContent);
  await type("Add words", "വില,");
  await type("Add words", "how much");
  await act(async () => field("Add words").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  expect(words()).toEqual(["വില", "how much"]);
  await act(async () => {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { getData: () => "price, link, PRICE\npp" } });
    field("Add words").dispatchEvent(paste);
  });
  expect(words()).toEqual(["വില", "how much", "price", "link", "pp"]);
  await press("Remove how much");
  // Typed, and saved without Enter.
  await type("Add words", "@aurimo");
  await press("Save as draft");
  expect(text()).toContain("Words cannot include a username such as @name.");
  await press("Remove @aurimo");
  await press("Save as draft");
  expect(state.bodies.at(-1)).toMatchObject({ words: ["വില", "price", "link", "pp"] });
});

it("reads and sends times as India time, wherever the browser is", async () => {
  keep({ id: "c1", ...input, startsAt: "2099-01-01T04:30:45.123Z", endsAt: "2099-01-02T18:29:00Z" });
  await show("tab=campaigns&campaign=c1");
  expect([field("Start (India time)").value, field("End (India time)").value]).toEqual(["2099-01-01T10:00", "2099-01-02T23:59"]);
  await type("End (India time)", "2099-01-01T09:00");
  await press("Save as draft");
  expect(text()).toContain("The end must be after the start.");
  await type("End (India time)", "2020-01-01T09:00");
  await press("Save as draft");
  expect(text()).toContain("The end is in the past.");
  await type("End (India time)", "2099-01-03T00:10");
  await press("Save as draft");
  // The start was not touched, so its seconds stay.
  expect(state.bodies.at(-1)).toMatchObject({ startsAt: "2099-01-01T04:30:45.123Z", endsAt: "2099-01-02T18:40:00.000Z" });
});

it("asks before unsaved changes are lost, by the tab, a link or the back button", async () => {
  await show("tab=campaigns");
  await press("New campaign");
  await type("Campaign name", "Onam");
  await press("All campaigns");
  expect(text()).toContain("Leave without saving?");
  // The safe one comes last, where the main button is.
  expect(all('[role="dialog"] button').map((item) => item.textContent).slice(0, 2)).toEqual(["Leave", "Stay"]);
  expect(document.activeElement?.textContent).toBe("Stay");
  await press("Stay");
  await act(async () => all("a").find((item) => item.textContent === "Integrations")!.click());
  expect(text()).toContain("Leave without saving?");
  await press("Stay");
  await act(async () => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
  expect(text()).toContain("Leave without saving?");
  expect(window.location.search).toContain("campaign=new");
  await press("Stay");
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  expect(field("Campaign name").value).toBe("Onam");
  await press("All campaigns");
  await press("Leave");
  expect(window.location.search).toBe("?tab=campaigns");
  await press("New campaign");
  expect(field("Campaign name").value).toBe("");
  await press("All campaigns");
  expect(text()).not.toContain("Leave without saving?");
});

it("keeps chosen posts in sight that are on another page or deleted, and asks Instagram once for each page", async () => {
  keep({ id: "c1", ...input, posts: ["p1", "p4", "gone"] });
  await show("tab=campaigns&campaign=c1");
  expect(all('[aria-label="Chosen posts"] input').map((item) => item.getAttribute("aria-label"))).toEqual(["Reel, 21 Dec 2026, About p4", "Reel, 21 Dec 2026, deleted on Instagram, About gone"]);
  expect(text()).toContain("3 of 50 chosen");
  await press("Show older posts");
  expect(all('[aria-label="Chosen posts"] input')).toHaveLength(1);
  await press("All campaigns");
  await show("tab=campaigns&campaign=c1");
  expect(state.calls.filter((call) => call.startsWith("GET instagram/media"))).toEqual(["GET instagram/media", "GET instagram/media?after=more"]);
  // A picture that does not load leaves the date.
  await act(async () => tile("About p1").parentElement!.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(tile("About p1").parentElement!.textContent).toBe("21 Dec 2026Reel21 Dec 2026About p1");
});

it("stops at 50 posts", async () => {
  keep({ id: "c1", ...input, posts: Array.from({ length: 50 }, () => "p1").map((id, index) => (index ? `x${index}` : id)), chosenPosts: Array.from({ length: 50 }, (_, index) => post(index ? `x${index}` : "p1")) });
  await show("tab=campaigns&campaign=c1");
  expect(tile("About p3").disabled).toBe(true);
  await tick(tile("About p1"));
  expect(tile("About p3").disabled).toBe(false);
});

it.each([
  [new ApiError("Instagram is busy with your account.", 429, [{ code: "RATE_LIMITED", details: null }]), "Try again"],
  [new ApiError("Instagram asks you to log in again.", 409, [{ code: "INTEGRATION_NOT_CONNECTED", details: { reason: "reconnect" } }]), "Reconnect"],
])("says why the posts did not load and what to press (%s)", async (error, action) => {
  state.answer = (call) => {
    if (call === "GET instagram/media") throw error;
  };
  await show("tab=campaigns&campaign=new");
  expect(text()).toContain(error.message);
  expect(button(action)).toBeDefined();
  expect(sentTo("GET instagram/media")).toBe(1);
});

it("lists campaigns with their numbers and what is wrong with them", async () => {
  state.view.connection.commentsOn = false;
  state.campaigns = [
    row({ notConfirmed: 2, noProducts: { count: 12, lastAt: "2026-12-24T20:00:00Z" }, products: { total: 1, notForSale: ["Green Saree"] } }),
    row({ id: "c2", name: "Kurta reel", posts: "all", status: "ended", endsAt: "2026-12-21T05:00:00Z", current: false }),
    row({ id: "c3", name: "Archived one", archivedAt: "2026-12-22T05:00:00Z", status: "archived" }),
  ];
  await show("tab=campaigns");
  const rows = () => all("tbody tr").map((item) => item.textContent);
  expect(rows()).toHaveLength(2);
  expect(rows()[0]).toMatch(/Onam sareesSince 20 Dec 2026.*12 comments got no DM.*25 Dec 2026.*Green Saree cannot be bought now, so no DM goes out\. Choose another product or refill stock\.Active.*2142 not confirmed.*₹26,982/);
  expect(rows()[1]).toContain("Earlier Instagram account");
  expect(rows()[1]).not.toContain("not confirmed");
  expect(text()).toContain("1 campaign is active, but it sends no DM.");
  await press("Turn on");
  expect(state.bodies).toEqual([{ commentsOn: true }]);
  expect(text()).not.toContain("campaign replies are off");
  await press("Archived");
  expect(rows()).toEqual([expect.stringContaining("Archived one")]);
});

it("says what stops every campaign", async () => {
  state.view.connection.pauseReason = "plan";
  state.view.storeProblem = "unpublished";
  state.waitUntil = "2099-01-01T10:40:00Z";
  state.campaigns = [row()];
  await show("tab=campaigns");
  expect(text()).toContain("your PostBus plan has ended");
  expect(text()).toContain("Your Mini Store is not published.");
  expect(text()).toContain("DMs are waiting until 1 Jan 2099, 4:10 pm");
});

it("lets a chat member look, and change nothing", async () => {
  signIn("OPERATOR");
  state.campaigns = [row()];
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns");
  expect(host.querySelector('[role="switch"]')).toBeNull();
  expect(button("New campaign")).toBeUndefined();
  expect(text()).not.toContain("Turn this off");
  await press("Onam sarees");
  expect(preview()).toContain("Green Saree - ₹1,499");
  for (const name of ["Save changes", "Pause", "End", "Archive"]) expect(button(name)).toBeUndefined();
  expect(all("input, textarea")).toEqual([]);
  await show("tab=campaigns&campaign=new");
  expect(text()).toContain("You cannot create a campaign");
  expect(state.calls.filter((call) => /media|instagram\/products/.test(call))).toEqual([]);
});

it("asks before it ends a campaign, and then only shows it", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1");
  await press("End");
  expect(text()).toContain("This cannot be undone.");
  expect(sentTo("POST instagram/campaigns/c1/end")).toBe(0);
  await press("End campaign");
  expect(text()).toContain("This campaign is over and cannot be changed.");
  expect(button("End")).toBeUndefined();
  expect(button("Archive")).toBeDefined();
});

it("deletes a draft without asking a second time about unsaved changes", async () => {
  keep({ id: "c1", ...input });
  await show("tab=campaigns&campaign=c1");
  await type("Campaign name", "Other");
  await press("Delete draft");
  expect(text()).toContain("Your unsaved changes are lost.");
  await act(async () => all<HTMLButtonElement>('[role="dialog"] button').find((item) => item.textContent === "Delete draft")!.click());
  await settle();
  expect(text()).not.toContain("Leave without saving?");
  expect(window.location.search).toBe("?tab=campaigns");
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("This campaign was not found");
});

it("only offers to end or archive a campaign of an earlier account", async () => {
  keep({ id: "c1", ...input, ...active, current: false });
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("From an earlier Instagram account");
  expect(["Pause", "Resume", "End", "Archive", "Save changes"].filter(button)).toEqual(["End", "Archive"]);
});

// ---------------------------------------------------------------- a campaign that is over while its form is open

const ENDS = "2099-01-02T06:30:00Z";
const saveNew = "Save as a new campaign";
/** Opens a running campaign, changes its message, and lets its end pass. */
async function endWhileTyping(over: Record<string, unknown> = {}) {
  keep({ id: "c1", ...input, ...active, endsAt: ENDS, ...over });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "M");
  passTheEnd();
  await type("Message in the DM", "Mi");
}
function passTheEnd() {
  const real = Date;
  vi.stubGlobal("Date", class extends real {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [Date.parse("2099-01-02T06:31:00Z")]) as []));
    }
    static now = () => real.parse("2099-01-02T06:31:00Z");
  });
}

it("keeps the form when the campaign ends while the seller types, and saves it as a new draft without the dates that passed", async () => {
  await endWhileTyping({ startsAt: "2026-12-20T06:00:00Z" });
  const box = field("Message in the DM");
  await type("Message in the DM", "Mine");
  await settle();
  expect(field("Message in the DM")).toBe(box);
  expect(box.value).toBe("Mine");
  expect(text()).toContain("This campaign has ended");
  for (const name of ["Save changes", "Save as draft", "Launch", "Pause", "Resume", "End", "Archive"]) expect(button(name)).toBeUndefined();
  await press(saveNew);
  expect(state.calls.filter((call) => call.startsWith("PATCH"))).toEqual([]);
  expect(state.bodies.at(-1)).toMatchObject({ message: "Mine", startsAt: null, endsAt: null });
  expect(state.details.get("c1")).toMatchObject({ message: "Here it is" });
  expect(window.location.search).toBe("?tab=campaigns&campaign=c-new");
  expect(field("Message in the DM")).toBe(box);
  expect(text()).toContain("Dates that had passed were left out");
  expect(text()).not.toContain("This campaign has ended");
  expect(button("Launch")).toBeDefined();
  // The copy is a draft like every other one, and nothing is left behind.
  await type("Message in the DM", "Mine too");
  await press("Save as draft");
  expect(state.details.get("c-new")).toMatchObject({ message: "Mine too" });
  expect(window.sessionStorage.length).toBe(0);
});

it("keeps a new end date and what is typed while the copy is being saved", async () => {
  await endWhileTyping();
  await type("End (India time)", "2099-02-01T10:00");
  let finish = () => {};
  state.answer = (call) => (call === "POST instagram/campaigns" ? new Promise((resolve) => (finish = () => resolve(undefined))) : undefined);
  await act(async () => button(saveNew)!.click());
  await type("Message in the DM", "Mine, and more");
  await act(async () => finish());
  await settle();
  expect(state.details.get("c-new")).toMatchObject({ message: "Mi", endsAt: "2099-02-01T04:30:00.000Z" });
  expect(field("Message in the DM").value).toBe("Mine, and more");
  expect(text()).not.toContain("were left out");
  state.answer = null;
  await press("Save as draft");
  expect(state.details.get("c-new")).toMatchObject({ message: "Mine, and more" });
});

it("makes one copy when the answer to saving it was lost", async () => {
  await endWhileTyping();
  let deaf = true;
  state.answer = (call) => {
    if (deaf && call === "GET instagram/campaigns/c-new") throw lost();
    if (!deaf || call !== "POST instagram/campaigns") return;
    keep(state.bodies.at(-1)!);
    throw lost();
  };
  await press(saveNew);
  expect(text()).toContain("We could not check whether it was saved");
  expect(field("Message in the DM").value).toBe("Mi");
  deaf = false;
  await press(saveNew);
  expect([...state.details.keys()]).toEqual(["c1", "c-new"]);
  expect(window.location.search).toContain("campaign=c-new");
});

it("opens the old campaign again when the browser goes back from its copy", async () => {
  await endWhileTyping();
  await press(saveNew);
  await act(async () => window.history.replaceState(null, "", "/dashboard/integrations/instagram?tab=campaigns&campaign=c1"));
  await settle();
  expect(text()).toContain("This campaign is over and cannot be changed.");
  expect(field("Message in the DM")).toBeUndefined();
});

it.each([
  ["archived", (call: string) => {
    if (call !== "PATCH instagram/campaigns/c1") return;
    keep({ ...state.details.get("c1")!, status: "archived", archivedAt: "2026-12-22T05:00:00Z" });
    throw new ApiError("This campaign is archived. Create a new one instead.", 409);
  }, "This campaign is archived"],
  ["deleted", (call: string) => {
    if (call !== "PATCH instagram/campaigns/c1") return;
    state.details.delete("c1");
  }, "This campaign was not found"],
])("offers a copy when saving finds the campaign %s", async (_, answer, title) => {
  keep({ id: "c1", ...input, ...(title.includes("archived") ? active : {}) });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  state.answer = answer;
  await press(title.includes("archived") ? "Save changes" : "Save as draft");
  expect(text()).toContain(title);
  expect(field("Message in the DM").value).toBe("Mine");
  for (const name of ["Save changes", "Save as draft", "Launch", "Pause", "Delete draft"]) expect(button(name)).toBeUndefined();
  state.answer = null;
  await press(saveNew);
  expect(window.location.search).toMatch(/campaign=c-new/);
  expect(field("Message in the DM").value).toBe("Mine");
  expect(button("Launch")).toBeDefined();
});

it.each(["ended", "deleted"])("offers waiting text on the page of a campaign that was %s", async (how) => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  await goAway();
  if (how === "ended") keep({ ...state.details.get("c1")!, status: "ended", endsAt: "2026-12-21T05:00:00Z" });
  else state.details.delete("c1");
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("You have changes that were not saved");
  await press("Open the editor");
  await press("Use them");
  expect(field("Message in the DM").value).toBe("Mine");
  await press(saveNew);
  expect(state.details.get("c-new")).toMatchObject({ message: "Mine", launchedAt: null });
  await goAway();
  await show("tab=campaigns&campaign=c1");
  expect(text()).not.toContain("were not saved");
});

it("keeps the typed text when Instagram is disconnected or the account is another one, and offers no copy", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  state.view = { ...state.view, connection: { ...state.view.connection, status: "DISCONNECTED" } };
  await act(async () => void client.invalidateQueries({ queryKey: ["instagram"], exact: true }));
  await settle();
  expect(field("Message in the DM").value).toBe("Mine");
  expect(text()).toContain("Instagram is not connected");
  expect([button("Save changes"), button(saveNew), button("Pause")]).toEqual([undefined, undefined, undefined]);
  state.view = { ...state.view, connection: { ...state.view.connection, status: "CONNECTED" } };
  keep({ ...state.details.get("c1")!, current: false });
  await act(async () => void client.invalidateQueries({ queryKey: ["instagram"] }));
  await settle();
  expect(field("Message in the DM").value).toBe("Mine");
  expect(text()).toContain("From an earlier Instagram account");
  expect([button("Save changes"), button(saveNew), button("Pause")]).toEqual([undefined, undefined, undefined]);
});

it("shows the page and not the form after the seller ends the campaign in the editor", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  await press("End");
  expect(text()).toContain("No more DMs go out, also not for comments that are still waiting.");
  expect(text()).toContain("Your unsaved changes are lost.");
  await press("End campaign");
  expect(text()).toContain("This campaign is over and cannot be changed.");
  expect(text()).not.toContain("were not saved");
  expect(window.sessionStorage.length).toBe(0);
});

// ---------------------------------------------------------------- while the offer of unsaved text is open

const chooseFirst = "First choose: use your unsaved changes, or discard them.";
const waitingText = () => {
  const [key] = Object.keys(window.sessionStorage);
  return key ? (JSON.parse(window.sessionStorage.getItem(key)!) as { form: { message: string } }).form.message : null;
};
/** Types "Mine" for a campaign, leaves the page, lets something happen to it, and opens the editor again. */
async function openWithOffer(campaign: Record<string, unknown>, how?: "ended" | "archived" | "deleted") {
  keep({ id: "c1", ...input, ...campaign });
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("Message in the DM", "Mine");
  await goAway();
  if (how === "ended") keep({ ...state.details.get("c1")!, status: "ended", endsAt: "2026-12-21T05:00:00Z" });
  if (how === "archived") keep({ ...state.details.get("c1")!, status: "archived", archivedAt: "2026-12-22T05:00:00Z" });
  if (how === "deleted") state.details.delete("c1");
  await show(`tab=campaigns&campaign=c1${how ? "" : "&edit=1"}`);
  if (how) await press("Open the editor");
  expect(field("Message in the DM").value).toBe("Here it is");
  expect(waitingText()).toBe("Mine");
}
const writes = () => state.calls.filter((call) => /^(POST|PATCH) instagram\/campaigns/.test(call));

it.each(["ended", "archived", "deleted"] as const)("copies no text of a campaign that was %s before the seller chose which", async (how) => {
  await openWithOffer(active, how);
  expect(text()).toContain(chooseFirst);
  await press(saveNew);
  expect(writes()).toEqual([]);
  expect(button("Use them")).toBeDefined();
  expect(waitingText()).toBe("Mine");
  await press("Use them");
  expect(text()).not.toContain(chooseFirst);
  expect(waitingText()).toBe("Mine");
  await press(saveNew);
  expect(state.details.get("c-new")).toMatchObject({ message: "Mine" });
  expect(window.sessionStorage.length).toBe(0);
});

it.each(["ended", "archived", "deleted"] as const)("copies the old text of a campaign that was %s after Discard", async (how) => {
  await openWithOffer(active, how);
  await press("Discard");
  expect(window.sessionStorage.length).toBe(0);
  await press(saveNew);
  expect(state.details.get("c-new")).toMatchObject({ message: "Here it is" });
  expect(window.sessionStorage.length).toBe(0);
});

it.each([
  ["a draft", {}, ["Save as draft", "Launch"]],
  ["a running campaign", active, ["Save changes"]],
])("saves and launches nothing of %s before the seller chose which text", async (_, campaign, names) => {
  await openWithOffer(campaign);
  expect(text()).toContain(chooseFirst);
  // Something typed beside the offer takes neither its place nor its copy.
  await type("Message in the DM", "Third");
  expect(waitingText()).toBe("Mine");
  for (const name of names) await press(name);
  expect(writes()).toEqual([]);
  expect(waitingText()).toBe("Mine");
  await press("Use them");
  await press(names.at(-1)!);
  expect(state.details.get("c1")).toMatchObject({ message: "Mine" });
  expect(window.sessionStorage.length).toBe(0);
});

it("keeps what is typed instead of the offer after Discard", async () => {
  await openWithOffer({});
  await type("Message in the DM", "Third");
  await press("Discard");
  expect(waitingText()).toBe("Third");
  await press("Save as draft");
  expect(state.details.get("c1")).toMatchObject({ message: "Third" });
  expect(window.sessionStorage.length).toBe(0);
});

it("keeps the offer when the seller leaves, or loads a newer version", async () => {
  await openWithOffer(active);
  await type("Message in the DM", "Third");
  keep({ ...state.details.get("c1")!, message: "Theirs" });
  await act(async () => void client.invalidateQueries({ queryKey: ["instagram"] }));
  await settle();
  await press("Load the newer version");
  expect(field("Message in the DM").value).toBe("Theirs");
  expect(waitingText()).toBe("Mine");
  await type("Message in the DM", "Third");
  await press("Results");
  await press("Leave");
  expect(waitingText()).toBe("Mine");
  expect(text()).toContain("You have changes that were not saved");
});

it("keeps the offer after Pause", async () => {
  await openWithOffer(active);
  await press("Pause");
  expect(state.details.get("c1")).toMatchObject({ status: "paused" });
  expect(waitingText()).toBe("Mine");
  await press("Use them");
  await press("Save changes");
  expect(state.details.get("c1")).toMatchObject({ message: "Mine", status: "paused" });
});

it.each([["End", "End campaign"], ["Archive", "Archive campaign"]])("keeps the offer after %s", async (name, sure) => {
  await openWithOffer(active);
  await press(name);
  expect(text()).not.toContain("Your unsaved changes are lost.");
  await press(sure);
  expect(waitingText()).toBe("Mine");
  await press("Open the editor");
  await press("Use them");
  await press(saveNew);
  expect(state.details.get("c-new")).toMatchObject({ message: "Mine" });
});

it("says that the offered text is lost with its draft", async () => {
  await openWithOffer({});
  await press("Delete draft");
  expect(text()).toContain("Your unsaved changes are lost.");
  await act(async () => all<HTMLButtonElement>('[role="dialog"] button').find((item) => item.textContent === "Delete draft")!.click());
  await settle();
  expect(window.sessionStorage.length).toBe(0);
});

it("gives no advice to reconnect for a campaign of an earlier account", async () => {
  state.campaigns = [row({ current: false, failed: { count: 3, lastAt: "2026-12-24T20:00:00Z" } })];
  keep({ id: "c1", ...input, ...active, current: false });
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("3 DMs did not go out in the last 7 days");
  expect(text()).not.toMatch(/reconnect|Ask an owner/i);
});

// ---------------------------------------------------------------- words that must be true

it.each<[string, () => void, string]>([
  ["nothing stops it", () => {}, "Campaign running again."],
  ["the store is not published", () => Object.assign(state.view, { storeProblem: "unpublished" }), "Campaign resumed."],
  ["the login is lost", () => Object.assign(state.view.connection, { status: "RECONNECT_NEEDED" }), "Campaign resumed."],
  ["the plan has ended", () => Object.assign(state.view.connection, { pauseReason: "plan" }), "Campaign resumed."],
  ["it starts later", () => keep({ ...state.details.get("c1")!, startsAt: "2099-01-01T05:00:00Z" }), "Campaign resumed."],
  ["its products are hidden", () => keep({ ...state.details.get("c1")!, chosenProducts: [{ ...PRODUCTS[0], state: "hidden" }] }), "Campaign resumed."],
])("says what is true after Resume when %s", async (_, given, words) => {
  keep({ id: "c1", ...input, ...active, status: "paused", pausedAt: "2026-12-21T05:00:00Z" });
  given();
  await show("tab=campaigns&campaign=c1");
  const done = vi.spyOn(toast, "success");
  await press("Resume");
  expect(done).toHaveBeenLastCalledWith(words);
});

it.each<[string, () => void]>([
  ["Instagram is connected again", () => Object.assign(state.view.connection, { status: "RECONNECT_NEEDED" })],
  ["your PostBus plan is active", () => Object.assign(state.view.connection, { pauseReason: "plan" })],
  ["customers can buy in your Mini Store", () => Object.assign(state.view, { storeProblem: "no_products" })],
])("does not say at the switch that comments are answered until %s", async (until, given) => {
  await show("tab=campaigns");
  expect(text()).toContain("On. Running campaigns answer comments with a DM.");
  await goAway();
  given();
  await show("tab=campaigns");
  expect(text()).not.toContain("Running campaigns answer comments with a DM.");
  expect(text()).toContain(`On, but no DM goes out until ${until}.`);
});

it.each([
  ["scheduled", "2099-01-01T04:30:00Z", true],
  ["a draft", null, false],
])("says that a change may be live already when a start at once cannot be checked (%s)", async (_, startsAt, live) => {
  keep({ id: "c1", ...input, ...(live ? active : {}), startsAt });
  await show("tab=campaigns&campaign=c1&edit=1");
  state.answer = (call) => {
    if (call.endsWith("campaigns/c1")) throw lost();
  };
  await type("Message in the DM", "Mine");
  await press(live ? "Save changes" : "Save as draft");
  expect(text()).toContain("We could not check whether it was saved");
  expect(text()).not.toContain("new comments may already");
  if (!live) return;
  await choose("Start now");
  await press("Save changes");
  expect(text()).toContain("new comments may already get its DM");
});

it("says that DMs did not go out, on the list, the page and in the editor", async () => {
  state.campaigns = [row({ failed: { count: 3, lastAt: "2026-12-24T20:00:00Z" } }), row({ id: "c2", name: "Old", status: "ended", endsAt: "2026-12-21T05:00:00Z", failed: { count: 1, lastAt: "2026-12-20T20:00:00Z" } })];
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns");
  const refused = "3 DMs did not go out in the last 7 days";
  expect(all("tbody tr")[0].textContent).toContain(refused);
  expect(all("tbody tr")[0].textContent).toContain("Open the campaign to see what to do.");
  expect(all("tbody tr")[1].textContent).not.toContain("did not go out");
  for (const search of ["campaign=c1", "campaign=c1&edit=1"]) {
    await show(`tab=campaigns&${search}`);
    expect(text()).toContain(refused);
    expect(button("Reconnect")).toBeDefined();
  }
  signIn("OPERATOR");
  await goAway();
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain(refused);
  expect(text()).toContain("Ask an owner or admin");
  expect(button("Reconnect")).toBeUndefined();
});

it("lets the seller press Reconnect again after staying on the page", async () => {
  state.view.connection.status = "RECONNECT_NEEDED";
  state.answer = (call) => (call === "POST instagram/connect" ? { url: "https://www.instagram.com/oauth/authorize" } : undefined);
  const leave = vi.spyOn(window.location, "assign").mockImplementation(() => void window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await show("tab=campaigns&campaign=new");
  // Nothing is asked: the browser is on its way.
  await press("Reconnect");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_100)); });
  expect(button("Reconnect")!.disabled).toBe(true);
  await goAway();
  await show("tab=campaigns&campaign=new");
  await type("Campaign name", "Onam");
  await press("Reconnect");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_100)); });
  expect(leave).toHaveBeenCalledTimes(2);
  expect(button("Reconnect")!.disabled).toBe(false);
});

// The last one: signing out counts for the whole page, which is loaded anew after it.
it("does not ask about unsaved text at sign-out, and keeps none of it", async () => {
  await show("tab=campaigns&campaign=new");
  await type("Campaign name", "Onam");
  let asked = false;
  vi.spyOn(window.location, "assign").mockImplementation(() => {
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    asked = unload.defaultPrevented;
  });
  await act(async () => signOutTo("/login"));
  expect(window.location.assign).toHaveBeenCalledWith("/login");
  expect(asked).toBe(false);
  await type("Campaign name", "Onam sarees");
  expect(window.sessionStorage.length).toBe(0);
});
