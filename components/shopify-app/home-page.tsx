"use client";

import { useQuery } from "@tanstack/react-query";
import { useShopifyApi, useShopifyAppRoute } from "@/components/shopify-app/api";
import { useAppNavigate } from "@/components/shopify-app/app-bridge";
import { homePlanBanner } from "@/components/shopify-app/billing";
import { setupChecklist } from "@/components/shopify-app/setup";
import type { IndiaPostSettings, Kpis } from "@/components/shopify-app/types";
import { ErrorBanner, SectionSkeleton } from "@/components/shopify-app/ui";
import type { ShopifyBootstrapPayload } from "@/lib/shopify-app/bootstrap";

/** Each stat opens the Orders view that lists those orders. "Needs attention" turns red when above zero. */
const KPI_CARDS: Array<{ key: keyof Kpis; label: string; href: string; alert?: boolean }> = [
  { key: "readyToShip", label: "Ready to ship", href: "/shopify/orders?show=unfulfilled" },
  { key: "booked", label: "Booked", href: "/shopify/orders?show=booked" },
  { key: "inTransit", label: "In transit", href: "/shopify/orders?show=all" },
  { key: "delivered", label: "Delivered", href: "/shopify/orders?show=all" },
  { key: "failed", label: "Needs attention", href: "/shopify/orders?show=all", alert: true },
];

export function ShopifyHomePage() {
  const api = useShopifyApi();
  const route = useShopifyAppRoute();
  const navigate = useAppNavigate();

  // Bootstrap first: it verifies the shop, provisions the workspace and starts the first order import.
  const bootstrap = useQuery({
    queryKey: ["bootstrap"],
    queryFn: () => route<ShopifyBootstrapPayload>("bootstrap"),
  });
  const ready = bootstrap.isSuccess;
  const indiaPost = useQuery({
    queryKey: ["india-post"],
    queryFn: () => api<IndiaPostSettings>("integrations/india-post"),
    enabled: ready,
  });
  const kpis = useQuery({
    queryKey: ["kpis"],
    queryFn: () => api<Kpis>("dashboard/kpis"),
    enabled: ready,
  });

  if (bootstrap.isError) {
    return (
      <s-page heading="PostBus">
        <ErrorBanner heading="PostBus couldn't open" error={bootstrap.error} onRetry={() => bootstrap.refetch()} />
      </s-page>
    );
  }

  const needsReauth = bootstrap.data?.shippingReadiness === "authorization_required";
  const planBanner = homePlanBanner(bootstrap.data?.plan);
  const steps = indiaPost.data ? setupChecklist(indiaPost.data, kpis.data?.booked.value ?? 0) : null;
  const done = steps?.filter((step) => step.done).length ?? 0;
  const setupDone = Boolean(steps) && done === steps!.length;
  // Only the next open step gets a primary button, so the merchant always knows what to do now.
  const nextStep = steps?.find((step) => !step.done);

  return (
    <s-page heading="PostBus">
      {/* The title bar always draws primary-action dark, so during setup Book orders moves to a
          secondary action and the guide's next step stays the one primary button on the page. */}
      <s-button
        slot={setupDone ? "primary-action" : "secondary-actions"}
        variant={setupDone ? "primary" : "secondary"}
        onClick={() => navigate("/shopify/orders")}
      >
        Book orders
      </s-button>

      {needsReauth ? (
        <s-banner tone="warning" heading="Reconnect Shopify">
          <s-paragraph>
            PostBus lost access to your store. Close and reopen the app from Shopify Admin to reconnect. Orders won&apos;t
            sync until then.
          </s-paragraph>
        </s-banner>
      ) : null}

      {planBanner ? (
        <s-banner tone={planBanner.tone} heading={planBanner.heading}>
          <s-paragraph>{planBanner.text}</s-paragraph>
          <s-button slot="secondary-actions" onClick={() => navigate("/shopify/billing")}>
            See plans
          </s-button>
        </s-banner>
      ) : null}

      {!steps ? (
        <SectionSkeleton heading="Setup guide" lines={4} />
      ) : !setupDone ? (
        <s-section heading="Setup guide">
          <s-text slot="supplemental" color="subdued">{`${done} of ${steps.length} steps completed`}</s-text>
          <s-stack gap="small">
            <s-paragraph color="subdued">Finish these steps to book India Post shipments from Shopify.</s-paragraph>
            {steps.map((step, index) => {
              const current = step.id === nextStep?.id;
              return (
                <s-stack key={step.id} gap="small">
                  {index > 0 ? <s-divider /> : null}
                  <s-grid gridTemplateColumns="auto 1fr auto" gap="small-200" alignItems="center">
                    <s-icon type={step.done ? "check-circle" : "circle"} tone={step.done ? "success" : "neutral"} />
                    <s-stack gap="small-500">
                      <s-text type={current ? "strong" : "generic"} color={step.done ? "subdued" : "base"}>
                        {step.label}
                      </s-text>
                      {current ? <s-text color="subdued">{step.help}</s-text> : null}
                    </s-stack>
                    {step.done ? null : (
                      <s-button variant={current ? "primary" : "tertiary"} onClick={() => navigate(step.href)}>
                        {step.action}
                      </s-button>
                    )}
                  </s-grid>
                </s-stack>
              );
            })}
          </s-stack>
        </s-section>
      ) : null}

      {kpis.isError ? (
        <ErrorBanner heading="Couldn't load shipping stats" error={kpis.error} onRetry={() => kpis.refetch()} />
      ) : (
        <s-section heading="Last 30 days">
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(140px, 1fr))" gap="small">
            {KPI_CARDS.map((card) => {
              const value = kpis.data?.[card.key]?.value ?? 0;
              return (
                <s-clickable
                  key={card.key}
                  onClick={() => navigate(card.href)}
                  accessibilityLabel={`${card.label}: ${value}. View orders`}
                  padding="small-100"
                  border="base"
                  borderRadius="base"
                >
                  <s-stack gap="small-300">
                    <s-text color="subdued">{card.label}</s-text>
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      <s-heading>{kpis.data ? String(value) : "–"}</s-heading>
                      {card.alert && value > 0 ? <s-badge tone="critical">Check</s-badge> : null}
                    </s-stack>
                  </s-stack>
                </s-clickable>
              );
            })}
          </s-grid>
        </s-section>
      )}
    </s-page>
  );
}
