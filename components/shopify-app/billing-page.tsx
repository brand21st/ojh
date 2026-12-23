"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { errorMessage, useShopifyApi } from "@/components/shopify-app/api";
import { showToast } from "@/components/shopify-app/app-bridge";
import { PLAN_FEATURES, planAction, planBadge, planDate, planPrice, planStatusLine } from "@/components/shopify-app/billing";
import type { BillingPageData } from "@/components/shopify-app/types";
import { ErrorBanner, SectionSkeleton, StatusBadge } from "@/components/shopify-app/ui";

const BILLING_KEY = ["shopify-billing"];

export function ShopifyBillingPage() {
  const api = useShopifyApi();
  const billing = useQuery({ queryKey: BILLING_KEY, queryFn: () => api<BillingPageData>("billing/shopify") });
  const loadedPlan = billing.data?.planSlug;

  // Shopify returns here with ?approved=1. Say so once, and only after Shopify confirmed the plan.
  useEffect(() => {
    if (!loadedPlan) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("approved")) return;
    url.searchParams.delete("approved");
    window.history.replaceState(window.history.state, "", url);
    showToast("Your plan is ready");
  }, [loadedPlan]);

  return (
    <s-page heading="Billing">
      {billing.data ? (
        <BillingContent data={billing.data} />
      ) : billing.isError ? (
        <ErrorBanner heading="Couldn't load billing" error={billing.error} onRetry={() => billing.refetch()} />
      ) : (
        <>
          <SectionSkeleton heading="Your plan" lines={3} />
          <SectionSkeleton heading="Plans" lines={6} />
        </>
      )}
    </s-page>
  );
}

function BillingContent({ data }: { data: BillingPageData }) {
  const api = useShopifyApi();
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  const choose = useMutation({
    mutationFn: (plan: string) =>
      api<{ confirmationUrl: string }>("billing/shopify/subscribe", { method: "POST", body: { plan } }),
    onMutate: () => setError(null),
    onSuccess: ({ confirmationUrl }) => {
      setLeaving(true);
      // Shopify's approval page can't open inside the app frame.
      window.open(confirmationUrl, "_top");
    },
    onError: (caught) => setError(errorMessage(caught)),
  });

  const badge = planBadge(data.state);
  const { used, limit } = data.usage;
  const share = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const canCancel = Boolean(data.planSlug) && (data.state === "active" || data.state === "trial" || data.state === "frozen");

  return (
    <>
      {error ? (
        <s-banner tone="critical" heading="Couldn't change your plan">
          {error}
        </s-banner>
      ) : null}
      {data.testStore ? (
        <s-banner tone="info">This is a development store, so Shopify treats every plan as a test and charges nothing.</s-banner>
      ) : null}

      <s-section heading="Your plan">
        <s-stack gap="base">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-heading>{data.planName ?? (data.state === "trial" ? "All features" : "No plan")}</s-heading>
            <StatusBadge label={badge.label} tone={badge.tone} />
          </s-stack>
          <s-paragraph>{planStatusLine(data)}</s-paragraph>
          {limit && data.state !== "ended" ? (
            <s-stack gap="small-300">
              <s-text>{`${used.toLocaleString("en-IN")} of ${limit.toLocaleString("en-IN")} orders used`}</s-text>
              <div
                role="progressbar"
                aria-label="Orders used"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={share}
                style={{ height: 8, borderRadius: 4, background: "#e3e3e3", overflow: "hidden" }}
              >
                <div style={{ width: `${share}%`, height: "100%", background: share >= 90 ? "#c70a24" : "#303030" }} />
              </div>
              {used >= limit ? (
                <s-text tone="critical">Booking is stopped until you upgrade or the next 30 days start.</s-text>
              ) : null}
            </s-stack>
          ) : null}
          {canCancel ? <CancelPlan data={data} onError={setError} /> : null}
        </s-stack>
      </s-section>

      {data.state === "direct" ? null : (
        <s-section heading="Plans">
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(220px, 1fr))" gap="base">
            {data.plans.map((plan) => {
              const action = planAction(data, plan);
              return (
                <s-box key={plan.slug} padding="base" border="base" borderRadius="base">
                  <s-stack gap="base">
                    <s-stack gap="small-300">
                      <s-heading>{plan.name}</s-heading>
                      <s-text type="strong">{`${planPrice(plan)} every 30 days`}</s-text>
                      <s-text color="subdued">{`Up to ${plan.orderLimit.toLocaleString("en-IN")} orders`}</s-text>
                    </s-stack>
                    <s-unordered-list>
                      {(PLAN_FEATURES[plan.slug] ?? []).map((feature) => (
                        <s-list-item key={feature}>{feature}</s-list-item>
                      ))}
                    </s-unordered-list>
                    {action ? (
                      <s-button
                        variant={plan.slug === "pro" ? "primary" : "secondary"}
                        loading={(choose.isPending || leaving) && choose.variables === plan.slug}
                        disabled={(choose.isPending || leaving) && choose.variables !== plan.slug}
                        onClick={() => choose.mutate(plan.slug)}
                      >
                        {action}
                      </s-button>
                    ) : (
                      <s-badge tone="success">Your plan</s-badge>
                    )}
                  </s-stack>
                </s-box>
              );
            })}
          </s-grid>
          <s-paragraph color="subdued">
            You approve every change in Shopify first, and Shopify adds it to your store&apos;s bill. India Post postage is
            separate.
          </s-paragraph>
        </s-section>
      )}
    </>
  );
}

function CancelPlan({ data, onError }: { data: BillingPageData; onError: (message: string | null) => void }) {
  const api = useShopifyApi();
  const queryClient = useQueryClient();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const cancel = useMutation({
    mutationFn: () => api<BillingPageData>("billing/shopify/cancel", { method: "POST", body: {} }),
    onMutate: () => onError(null),
    onSuccess: (next) => {
      queryClient.setQueryData(BILLING_KEY, next);
      void queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
      showToast("Plan cancelled");
    },
    onError: (caught) => onError(errorMessage(caught)),
    onSettled: () => modal.current?.hideOverlay(),
  });

  return (
    <>
      <s-stack direction="inline">
        <s-button variant="secondary" onClick={() => modal.current?.showOverlay()}>
          Cancel plan
        </s-button>
      </s-stack>
      <s-modal ref={modal} heading={`Cancel ${data.planName ?? "plan"}?`}>
        <s-paragraph>
          {`You can keep using PostBus until ${planDate(data.state === "trial" ? data.trialEndsAt : data.periodEndsAt)}. After that, booking stops. Shopify won't refund the days you've already paid for.`}
        </s-paragraph>
        <s-button slot="primary-action" variant="primary" tone="critical" loading={cancel.isPending} onClick={() => cancel.mutate()}>
          Cancel plan
        </s-button>
        <s-button slot="secondary-actions" onClick={() => modal.current?.hideOverlay()}>
          Keep plan
        </s-button>
      </s-modal>
    </>
  );
}
