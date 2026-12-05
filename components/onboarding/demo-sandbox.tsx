"use client";

import { useEffect, useReducer } from "react";
import Link from "next/link";
import { FlaskConical, Printer, RotateCcw, Truck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { trackOnboarding } from "@/lib/hooks/use-onboarding";
import { DEMO_ORDERS, demoReducer, initialDemoState } from "@/modules/onboarding/demo-fixtures";

/**
 * Demo booking walkthrough. Everything happens in component state: no API call, no barcode from
 * your series, no usage counted, no WhatsApp or email, no shipment rows. Only the single
 * "demo started" onboarding event is sent so setup progress reports can count it.
 */
export function DemoSandbox() {
  const [state, dispatch] = useReducer(demoReducer, undefined, initialDemoState);

  useEffect(() => {
    trackOnboarding("onboarding_demo_started", { source: "demo_page" });
  }, []);

  const bookedCount = Object.keys(state.booked).length;

  return (
    <div className="space-y-6">
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
      >
        <FlaskConical className="size-4" aria-hidden />
        <strong>Demo mode</strong> — these orders are samples. Nothing is sent to India Post, no barcode is used and no
        customer is notified.
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="text-base">1. Book sample orders</CardTitle>
            <CardDescription>In your real workspace this is the Orders page. Here, booking happens instantly.</CardDescription>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => dispatch({ type: "reset" })}>
            <RotateCcw /> Reset
          </Button>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="py-2 pr-3 font-medium">Order</th>
                  <th className="py-2 pr-3 font-medium">Customer</th>
                  <th className="py-2 pr-3 font-medium">Destination</th>
                  <th className="py-2 pr-3 font-medium">Service</th>
                  <th className="py-2 pr-3 font-medium">Barcode</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {DEMO_ORDERS.map((order) => {
                  const booked = state.booked[order.id];
                  const labelled = state.labelled.includes(order.id);
                  return (
                    <tr key={order.id} className="border-t border-border">
                      <td className="py-2 pr-3 font-medium text-ink">{order.orderNumber}</td>
                      <td className="py-2 pr-3">{order.customer}</td>
                      <td className="py-2 pr-3">
                        {order.city} · {order.pincode}
                      </td>
                      <td className="py-2 pr-3">
                        {order.service} · {order.weightGrams} g
                      </td>
                      <td className="py-2 pr-3 font-mono text-xs">{booked ? booked.barcode : "—"}</td>
                      <td className="py-2 text-right">
                        {!booked ? (
                          <Button type="button" size="xs" onClick={() => dispatch({ type: "book", orderId: order.id })}>
                            <Truck /> Book (demo)
                          </Button>
                        ) : labelled ? (
                          <Badge variant="success">Label printed</Badge>
                        ) : (
                          <Button type="button" size="xs" variant="secondary" onClick={() => dispatch({ type: "label", orderId: order.id })}>
                            <Printer /> Print label (demo)
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">2. What happens for real</CardTitle>
          <CardDescription>
            {bookedCount > 0
              ? `You booked ${bookedCount} sample order${bookedCount === 1 ? "" : "s"}. With your India Post connection, PostBus takes the next number from your barcode series, books it with India Post, and makes the label ready to print.`
              : "Book a sample order above to see the flow."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/onboarding" className={buttonVariants({ size: "sm" })}>
            Back to setup checklist
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
