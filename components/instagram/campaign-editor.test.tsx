// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InstagramPage } from "@/components/instagram/instagram-page";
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
    if (call === "POST instagram/campaigns") return keep({ id: "c-new", ...body });
    const campaign = state.details.get(id);
    if (!campaign) throw new ApiError("This campaign was not found.", 404);
    if (init?.method === "DELETE") return state.details.delete(id);
    if (init?.method === "PATCH") return keep({ ...campaign, ...body });
    if (action === "launch") {
      state.view = { ...state.view, connection: { ...state.view.connection, commentsOn: true } };
      return keep({ ...campaign, status: "active", launchedAt: "2026-12-20T05:00:00Z" });
    }
    if (action === "pause") return keep({ ...campaign, status: "paused", pausedAt: "2026-12-21T05:00:00Z" });
    if (action === "end") return keep({ ...campaign, status: "ended", endsAt: "2026-12-21T05:00:00Z" });
    return campaign;
  },
}));
let versions = 0;
/** As the server answers after a change. */
function keep(campaign: Record<string, unknown>) {
  const made = {
    launchedAt: null, pausedAt: null, archivedAt: null, createdAt: "2026-12-19T05:00:00Z", status: "draft", current: true,
    chosenPosts: Array.isArray(campaign.posts) ? campaign.posts.map((id) => [...POSTS, post("p4"), post("gone", { missingAt: "2026-12-22T05:00:00Z" })].find((item) => item.id === id)) : [],
    chosenProducts: PRODUCTS.filter(({ id }) => ((campaign.products as { ids?: string[] }).ids ?? []).includes(id)),
    ...campaign, updatedAt: `v${(versions += 1)}`,
  };
  state.details.set(String(campaign.id), made);
  return made;
}
const input = { name: "Onam sarees", posts: ["p1"], words: ["price"], products: { mode: "pick", ids: [SAREE] }, message: "Here it is", publicReplies: [], startsAt: null, endsAt: null };
const active = { launchedAt: "2026-12-20T05:00:00Z", status: "active" };
const row = (over: Record<string, unknown> = {}) => ({
  id: "c1", connectionId: "x", name: "Onam sarees", posts: ["p1"], launchedAt: "2026-12-20T05:00:00Z", startsAt: null, endsAt: null, pausedAt: null, archivedAt: null, createdAt: "2026-12-19T05:00:00Z",
  status: "active", current: true, products: null, noProducts: { count: 0, lastAt: null }, dmed: 214, notConfirmed: 0, answered: 121, tapped: 96, ordered: 18, orders: 18, sales: 26982, ...over,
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

const signIn = (role: MemberRole) => (state.me = { user: { id: "u", email: "a@b.c", fullName: "Asha" }, role, permissions: permissionsFor(role), organization: { id: "o", name: "Shop", slug: "shop" }, instagram: { open: true, connected: true } });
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
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Object.assign(window.history, { pushState: original.push, replaceState: original.replace });
  vi.unstubAllGlobals();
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
  expect(state.bodies.at(-1)).toEqual({ ...input, words: [] });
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
    if (call.endsWith("/launch")) throw new ApiError("Publish your store before you launch this campaign.", 409, [{ code: "CONFLICT", details: null }]);
  };
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Launch and turn on campaign replies");
  expect(text()).toContain("Saved as a draft, but not launched");
  expect(text()).toContain("Publish your store before you launch this campaign.");
  expect(window.location.search).toContain("campaign=c-new");
  state.answer = null;
  await press("Launch and turn on campaign replies");
  expect(sentTo("POST instagram/campaigns")).toBe(1);
  expect(sentTo("PATCH instagram/campaigns/c-new")).toBe(1);
  expect(text()).toContain("Changes count for new comments only.");
  expect(button("Launch")).toBeUndefined();
});

it("takes a launch as done when only its answer was lost", async () => {
  state.answer = (call) => {
    if (!call.endsWith("/launch")) return;
    keep({ ...state.details.get("c-new")!, ...active });
    throw new TypeError("Failed to fetch");
  };
  await show("tab=campaigns&campaign=new");
  await fillIn();
  await press("Launch");
  expect(text()).not.toContain("not launched");
  expect(button("Pause")).toBeDefined();
});

it("offers the newer version after a conflict, and keeps what was typed until then", async () => {
  keep({ id: "c1", ...input, ...active });
  await show("tab=campaigns&campaign=c1");
  await type("Message in the DM", "Mine");
  keep({ id: "c1", ...input, ...active, message: "Theirs" });
  state.answer = (call) => {
    if (call === "PATCH instagram/campaigns/c1") throw new ApiError("This campaign was changed a moment ago. Load it again.", 409, [{ code: "CONFLICT", details: { reason: "changed" } }]);
  };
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
