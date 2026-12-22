/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_TTL_MS, ActionCard, displayStatus, type SidekickActionCard } from "@/components/sidekick/action-card";
import { AnswerText, openLinks, safeDashboardHref } from "@/components/sidekick/message-list";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href} data-next-link>
      {children}
    </a>
  ),
}));

const NOW = Date.parse("2026-12-01T10:00:00.000Z");
const FRESH = new Date(NOW - 60_000).toISOString();
const OLD = new Date(NOW - ACTION_TTL_MS - 1000).toISOString();

const card: SidekickActionCard = {
  actionId: "a1",
  kind: "retry_bookings",
  status: "pending",
  result: null,
  preview: {
    title: "Retry 2 failed bookings",
    items: [{ label: "veyncult-1099", detail: "Speed Post" }, { label: "veyncult-1143" }],
    skipped: [{ label: "veyncult-1150", reason: "Address is missing a PIN code" }],
    confirmLabel: "Retry 2 bookings",
  },
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

function buttons() {
  return [...host!.querySelectorAll("button")];
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("ActionCard", () => {
  it("shows title, items, skipped reasons and Confirm/Cancel while pending", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const el = render(<ActionCard card={card} createdAt={FRESH} now={NOW} onConfirm={onConfirm} onCancel={onCancel} />);
    expect(el.textContent).toContain("Retry 2 failed bookings");
    expect(el.textContent).toContain("veyncult-1099");
    expect(el.textContent).toContain("Speed Post");
    expect(el.textContent).toContain("Address is missing a PIN code");
    const [confirm, cancel] = buttons();
    expect(confirm.textContent).toBe("Retry 2 bookings");
    expect(cancel.textContent).toBe("Cancel");
    act(() => confirm.click());
    act(() => cancel.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("disables both buttons while a decision is in flight", () => {
    render(<ActionCard card={card} createdAt={FRESH} now={NOW} busy onConfirm={() => {}} onCancel={() => {}} />);
    expect(buttons()).toHaveLength(2);
    expect(buttons().every((button) => button.disabled)).toBe(true);
  });

  it("shows the result and no buttons once done", () => {
    const done: SidekickActionCard = {
      ...card,
      status: "done",
      result: {
        message: "Queued 1 booking.",
        applied: ["veyncult-1099"],
        skipped: [{ label: "veyncult-1143", reason: "Already booked" }],
      },
    };
    const el = render(<ActionCard card={done} createdAt={FRESH} now={NOW} onConfirm={() => {}} onCancel={() => {}} />);
    expect(buttons()).toHaveLength(0);
    expect(el.textContent).toContain("Done");
    expect(el.textContent).toContain("Queued 1 booking.");
    expect(el.textContent).toContain("Already booked");
  });

  it("shows Already in progress for a running action", () => {
    const running: SidekickActionCard = {
      ...card,
      status: "running",
      result: { message: "This is already running.", applied: [], skipped: [] },
    };
    const el = render(<ActionCard card={running} createdAt={FRESH} now={NOW} onConfirm={() => {}} onCancel={() => {}} />);
    expect(buttons()).toHaveLength(0);
    expect(el.textContent).toContain("Already in progress");
  });

  it("shows Expired with no buttons for a pending card older than 15 minutes", () => {
    const el = render(<ActionCard card={card} createdAt={OLD} now={NOW} onConfirm={() => {}} onCancel={() => {}} />);
    expect(buttons()).toHaveLength(0);
    expect(el.textContent).toContain("Expired");
    expect(el.querySelector("[data-status]")?.getAttribute("data-status")).toBe("expired");
  });

  it("uses the server's expiresAt, not createdAt + 15 minutes, when it is known", () => {
    // Message saved late (createdAt is recent) but the action itself has already expired.
    const lateSave = { ...card, expiresAt: new Date(NOW - 1000).toISOString() };
    const el = render(<ActionCard card={lateSave} createdAt={FRESH} now={NOW} onConfirm={() => {}} onCancel={() => {}} />);
    expect(buttons()).toHaveLength(0);
    expect(el.querySelector("[data-status]")?.getAttribute("data-status")).toBe("expired");
  });

  it("keeps a card pending until expiresAt even if createdAt is older than 15 minutes", () => {
    expect(displayStatus("pending", OLD, NOW, new Date(NOW + 60_000).toISOString())).toBe("pending");
    expect(displayStatus("pending", FRESH, NOW, new Date(NOW).toISOString())).toBe("expired");
  });

  it("falls back to createdAt + 15 minutes without expiresAt", () => {
    expect(displayStatus("pending", OLD, NOW, null)).toBe("expired");
    expect(displayStatus("pending", FRESH, NOW, undefined)).toBe("pending");
    expect(displayStatus("pending", FRESH, NOW, "not a date")).toBe("pending");
  });

  it("shows Cancelled with no buttons", () => {
    const el = render(
      <ActionCard card={{ ...card, status: "cancelled" }} createdAt={FRESH} now={NOW} onConfirm={() => {}} onCancel={() => {}} />
    );
    expect(buttons()).toHaveLength(0);
    expect(el.textContent).toContain("Cancelled");
  });
});

describe("AnswerText", () => {
  it("renders bullets and line breaks as plain text", () => {
    const el = render(<AnswerText text={"First line\nSecond line\n- one\n- two <b>x</b>"} />);
    expect(el.querySelectorAll("p")).toHaveLength(2);
    expect([...el.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["one", "two <b>x</b>"]);
    expect(el.querySelector("b")).toBeNull();
  });

  it("links only relative dashboard paths", () => {
    const el = render(
      <AnswerText
        text={
          "Open [your wallet](/dashboard/wallet) or /dashboard/orders. See [docs](https://evil.example/x), [js](javascript:alert(1)) and https://site.example/dashboard/orders."
        }
      />
    );
    const links = [...el.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/dashboard/wallet", "/dashboard/orders"]);
    expect(el.textContent).toContain("docs (https://evil.example/x)");
    expect(el.textContent).toContain("https://site.example/dashboard/orders");
  });

  it("turns an Open: line of dashboard links into page buttons", () => {
    const el = render(
      <AnswerText text={"Recharge from the wallet.\nOpen: [Wallet](/dashboard/wallet), [Printing settings](/dashboard/settings?tab=printing)"} />
    );
    const links = [...el.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.textContent]);
    expect(links).toEqual([
      ["/dashboard/wallet", "Open Wallet"],
      ["/dashboard/settings?tab=printing", "Open Printing settings"],
    ]);
  });

  it("keeps an Open: line with outside links or extra words as plain text", () => {
    expect(openLinks("Open: [docs](https://evil.example)")).toBeNull();
    expect(openLinks("Open: [Wallet](/dashboard/wallet) to see your balance")).toBeNull();
    expect(openLinks("Open the Wallet page")).toBeNull();
    expect(openLinks("Open: [Wallet](/dashboard/wallet) and [Billing](/dashboard/billing)")).toHaveLength(2);
  });

  it("rejects protocol-relative and traversal hrefs", () => {
    expect(safeDashboardHref("/dashboard/orders?status=failed")).toBe("/dashboard/orders?status=failed");
    expect(safeDashboardHref("//evil.example/dashboard")).toBeNull();
    expect(safeDashboardHref("/dashboard//evil.example")).toBeNull();
    expect(safeDashboardHref("/dashboard/../admin")).toBeNull();
    expect(safeDashboardHref("/dashboard/%2e%2e/admin")).toBeNull();
    expect(safeDashboardHref("/dashboard/%2E%2E/admin")).toBeNull();
    expect(safeDashboardHref("/dashboard")).toBe("/dashboard");
    expect(safeDashboardHref("/dashboardx")).toBeNull();
    expect(safeDashboardHref("https://postbus.in/dashboard")).toBeNull();
  });
});
