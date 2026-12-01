/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { AdminTicketMessage } from "@/components/admin/sidekick-tickets/shared";
import { shortAge } from "@/components/admin/sidekick-tickets/shared";
import { formatToolArgs, TicketTranscript, TOOL_ARGS_MAX_CHARS } from "@/components/admin/sidekick-tickets/ticket-transcript";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const AT = "2026-12-01T10:00:00.000Z";

function message(partial: Partial<AdminTicketMessage> & Pick<AdminTicketMessage, "id" | "role" | "content">): AdminTicketMessage {
  return { toolCalls: null, pageContext: null, createdAt: AT, action: null, ...partial };
}

const messages: AdminTicketMessage[] = [
  message({
    id: "m1",
    role: "user",
    content: { text: "Why did <b>veyncult-1099</b> fail? see https://evil.example" },
    pageContext: { path: "/dashboard/orders" },
  }),
  message({
    id: "m2",
    role: "assistant",
    content: { text: "I couldn't find the cause, so I'm handing this to the team." },
    toolCalls: [
      { name: "get_order", arguments: { orderNumber: "veyncult-1099" }, ok: true },
      { name: "get_shipment", arguments: { id: "x" }, ok: false, error: "Not found" },
    ],
  }),
  message({
    id: "m3",
    role: "action",
    content: {
      actionId: "a1",
      kind: "retry_bookings",
      status: "pending",
      preview: { title: "Retry 1 failed booking", items: [{ label: "veyncult-1099" }], skipped: [], confirmLabel: "Retry" },
    },
    action: { status: "failed", result: { message: "India Post rejected the booking.", applied: [], skipped: [] } },
  }),
  message({ id: "m4", role: "admin", content: { text: "We fixed your PIN code mapping." } }),
];

describe("TicketTranscript", () => {
  it("labels merchant, Sidekick and PostBus team messages", () => {
    const el = render(<TicketTranscript messages={messages} />);
    const labels = [...el.querySelectorAll("[data-role-label]")].map((node) => node.textContent);
    expect(labels).toEqual(["Merchant", "Sidekick", "PostBus team"]);
    expect(el.textContent).toContain("on /dashboard/orders");
  });

  it("renders message text as text, with no HTML or links", () => {
    const el = render(<TicketTranscript messages={messages} />);
    expect(el.querySelector("b")).toBeNull();
    expect(el.querySelector("a")).toBeNull();
    expect(el.textContent).toContain("<b>veyncult-1099</b>");
  });

  it("puts Sidekick tool calls in a collapsed details element", () => {
    const el = render(<TicketTranscript messages={messages} />);
    const details = el.querySelectorAll("details[data-tool-calls]");
    expect(details).toHaveLength(1);
    const panel = details[0] as HTMLDetailsElement;
    expect(panel.open).toBe(false);
    expect(panel.querySelector("summary")?.textContent).toBe("What Sidekick checked (2)");
    expect(panel.textContent).toContain("get_order");
    expect(panel.textContent).toContain("Not found");
    expect(panel.querySelector("pre")?.textContent).toContain('"orderNumber": "veyncult-1099"');
  });

  it("shows an action card with its live status and result", () => {
    const el = render(<TicketTranscript messages={messages} />);
    const card = el.querySelector("[data-ticket-action]");
    expect(card?.getAttribute("data-status")).toBe("failed");
    expect(card?.textContent).toContain("Retry 1 failed booking");
    expect(card?.textContent).toContain("Failed");
    expect(card?.textContent).toContain("India Post rejected the booking.");
  });

  it("truncates long tool arguments", () => {
    const out = formatToolArgs({ blob: "x".repeat(5000) });
    expect(out.length).toBeLessThan(TOOL_ARGS_MAX_CHARS + 30);
    expect(out).toContain("(truncated)");
  });
});

describe("shortAge", () => {
  it("formats compact ages", () => {
    const now = Date.parse(AT);
    expect(shortAge(new Date(now - 30_000).toISOString(), now)).toBe("just now");
    expect(shortAge(new Date(now - 5 * 60_000).toISOString(), now)).toBe("5m ago");
    expect(shortAge(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe("3h ago");
    expect(shortAge(new Date(now - 2 * 86_400_000).toISOString(), now)).toBe("2d ago");
  });
});
