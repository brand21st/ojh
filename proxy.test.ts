import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/supabase/proxy", () => ({
  updateSession: async () => NextResponse.next(),
}));

import { proxy } from "@/proxy";

describe("proxy host canonicalization", () => {
  it("sends apex postbus.in to www so auth cookies stay on one host", async () => {
    const request = new NextRequest("https://postbus.in/auth/callback?code=abc");
    request.headers.set("host", "postbus.in");
    const response = await proxy(request);
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://www.postbus.in/auth/callback?code=abc");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
});

describe("browser reports to Sentry", () => {
  it.each(["www.postbus.in", "sunrise.postbus.in"])("passes on no cookies, sign-in or address details from %s", async (host) => {
    const request = new NextRequest(`https://${host}/monitoring?o=1&p=2&r=us`, {
      method: "POST",
      headers: {
        host,
        cookie: "sb-access-token=secret",
        authorization: "Bearer secret",
        referer: `https://${host}/dashboard/orders?q=9876543210`,
        "x-forwarded-for": "203.0.113.77",
        "cf-connecting-ip": "203.0.113.77",
        "content-type": "text/plain;charset=UTF-8",
        "content-length": "12",
        "user-agent": "Chrome",
        origin: `https://${host}`,
      },
    });
    const response = await proxy(request);
    // Next.js removes every header that is not in this list before it calls Sentry.
    expect(response.headers.get("x-middleware-override-headers")?.split(",").sort()).toEqual([
      "content-length",
      "content-type",
      "host",
      "origin",
      "user-agent",
    ]);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});
