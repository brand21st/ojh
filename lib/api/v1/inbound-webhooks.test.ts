import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { handleInboundWebhook } from "@/lib/api/v1/inbound-webhooks";

const eventsPath = "webhooks/india-post/4001908678/events";
const bookingPath = "webhooks/india-post/4001908678/booking";

function request(path: string, method: string) {
  return new NextRequest(`http://localhost/api/v1/${path}`, { method });
}

describe("India Post CEPT webhook reachability", () => {
  it("answers GET without requiring a session", async () => {
    await expect(handleInboundWebhook(request(eventsPath, "GET"), eventsPath)).resolves.toEqual({ ok: true });
    await expect(handleInboundWebhook(request(bookingPath, "GET"), bookingPath)).resolves.toEqual({ ok: true });
  });

  it("answers HEAD and OPTIONS the same way", async () => {
    await expect(handleInboundWebhook(request(eventsPath, "HEAD"), eventsPath)).resolves.toEqual({ ok: true });
    await expect(handleInboundWebhook(request(eventsPath, "OPTIONS"), eventsPath)).resolves.toEqual({ ok: true });
  });
});
