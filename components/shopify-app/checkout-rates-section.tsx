"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, useShopifyApi } from "@/components/shopify-app/api";
import { showToast } from "@/components/shopify-app/app-bridge";
import { SERVICE_OPTIONS } from "@/components/shopify-app/format";
import type { CheckoutRatesSettings } from "@/components/shopify-app/types";
import { ErrorBanner, StatusBadge } from "@/components/shopify-app/ui";
import type { CheckoutRatesConfig } from "@/modules/shopify/checkout-rates";

const ROUNDING = [
  { value: 0, label: "Exact price" },
  { value: 1, label: "Up to the next ₹1" },
  { value: 5, label: "Up to the next ₹5" },
  { value: 10, label: "Up to the next ₹10" },
] as const;

const rupees = (value: number) => `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Live India Post prices at Shopify checkout. Renders nothing while the feature is switched off. */
export function CheckoutRatesSection() {
  const api = useShopifyApi();
  const settings = useQuery({
    queryKey: ["checkout-rates"],
    queryFn: () => api<CheckoutRatesSettings>("checkout-rates"),
  });

  if (settings.data?.available === false) return null;
  return (
    <s-section heading="Shipping rates at checkout">
      <div id="checkout-rates">
        {settings.data ? (
          <CheckoutRatesForm settings={settings.data} />
        ) : settings.isError ? (
          <ErrorBanner heading="Couldn't load checkout rates" error={settings.error} onRetry={() => settings.refetch()} />
        ) : (
          <s-spinner accessibilityLabel="Loading checkout rates" />
        )}
      </div>
    </s-section>
  );
}

/** Shopify's own dialog; only stores that use live rates are ever asked for this permission. */
async function askForShippingPermission() {
  const response = await window.shopify?.scopes?.request(["write_shipping"]);
  if (response?.result !== "granted-all") {
    throw new Error("Shopify needs your permission before PostBus can add rates to checkout.");
  }
}

function CheckoutRatesForm({ settings }: { settings: Extract<CheckoutRatesSettings, { available: true }> }) {
  const api = useShopifyApi();
  const queryClient = useQueryClient();
  const [config, setConfig] = useState<CheckoutRatesConfig>(settings.config);
  const [fee, setFee] = useState(String(settings.config.handlingFee || ""));
  const [pincode, setPincode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const missing = [
    settings.setup.account ? null : "connect India Post",
    settings.setup.pickup ? null : "choose your pickup post office",
    settings.setup.parcel ? null : "save a default parcel",
  ].filter(Boolean);
  const ready = missing.length === 0;

  function draft(): CheckoutRatesConfig {
    const handlingFee = fee.trim() ? Number(fee) : 0;
    if (!Number.isFinite(handlingFee) || handlingFee < 0) throw new Error("Enter the handling fee in rupees, or leave it empty.");
    if (config.enabled && !config.services.length) throw new Error("Choose at least one India Post service.");
    return { ...config, handlingFee };
  }

  const save = useMutation({
    mutationFn: async () => {
      const next = draft();
      if (next.enabled && !settings.permissionGranted) await askForShippingPermission();
      return api<CheckoutRatesSettings>("checkout-rates", { method: "PUT", body: next });
    },
    onSuccess: (next) => {
      setError(null);
      queryClient.setQueryData(["checkout-rates"], next);
      showToast(config.enabled ? "Checkout rates are on" : "Checkout rates are off");
    },
    onError: (caught) => setError(errorMessage(caught)),
  });

  const preview = useMutation({
    mutationFn: async () =>
      api<{ rates: Array<{ name: string; price: number }> }>("checkout-rates/preview", {
        method: "POST",
        body: { pincode, config: draft() },
      }),
    onMutate: () => setError(null),
    onError: (caught) => setError(errorMessage(caught)),
  });

  function toggleService(code: CheckoutRatesConfig["services"][number], checked: boolean) {
    setConfig((current) => ({
      ...current,
      services: checked ? [...current.services, code] : current.services.filter((service) => service !== code),
    }));
  }

  return (
    <s-stack gap="base">
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <StatusBadge label={settings.live ? "On" : "Off"} tone={settings.live ? "success" : "neutral"} />
      </s-stack>
      <s-paragraph color="subdued">
        Customers see India Post&apos;s live price for their PIN code and cart weight. Shopify needs the Advanced plan or
        higher, or carrier-calculated shipping added to your plan.
      </s-paragraph>
      {settings.config.enabled && !settings.live ? (
        <s-banner tone="warning">Shopify isn&apos;t using these rates right now. Save again to turn them back on.</s-banner>
      ) : null}
      {ready ? null : <s-banner tone="info">{`Before turning this on, ${missing.join(", ")} in the sections above.`}</s-banner>}
      {error ? <s-banner tone="critical">{error}</s-banner> : null}
      <s-switch
        label="Show live India Post rates at checkout"
        checked={config.enabled}
        disabled={!ready && !config.enabled}
        onChange={(event) => {
          const enabled = event.currentTarget.checked;
          setConfig((current) => ({ ...current, enabled }));
        }}
      />
      {SERVICE_OPTIONS.map((option) => (
        <s-checkbox
          key={option.code}
          label={option.label}
          checked={config.services.includes(option.code)}
          onChange={(event) => toggleService(option.code, event.currentTarget.checked)}
        />
      ))}
      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))" gap="base">
        <s-number-field
          label="Handling fee"
          prefix="₹"
          min={0}
          details="Added to every India Post price."
          value={fee}
          onInput={(event) => setFee(event.currentTarget.value)}
        />
        <s-select
          label="Round the price"
          value={String(config.roundTo)}
          onChange={(event) => {
            const roundTo = ROUNDING.find((option) => String(option.value) === event.currentTarget.value)?.value ?? 0;
            setConfig((current) => ({ ...current, roundTo }));
          }}
        >
          {ROUNDING.map((option) => (
            <s-option key={option.value} value={String(option.value)}>
              {option.label}
            </s-option>
          ))}
        </s-select>
      </s-grid>
      <s-stack direction="inline" gap="base" alignItems="end">
        <s-text-field
          label="Try a customer PIN code"
          value={pincode}
          onInput={(event) => {
            preview.reset();
            setPincode(event.currentTarget.value.replace(/\D/g, "").slice(0, 6));
          }}
        />
        <s-button disabled={!ready || pincode.length !== 6} loading={preview.isPending} onClick={() => preview.mutate()}>
          Check price
        </s-button>
      </s-stack>
      {preview.data
        ? preview.data.rates.map((rate) => <s-text key={rate.name}>{`${rate.name}: ${rupees(rate.price)}`}</s-text>)
        : null}
      <s-paragraph color="subdued">
        The price check uses your default parcel. At checkout, PostBus uses your product weights and your default box size. If
        India Post doesn&apos;t answer in time, Shopify shows your backup rates. If the rates don&apos;t appear, add India
        Post (PostBus) to your shipping zones in Shopify under Settings, Shipping and delivery.
      </s-paragraph>
      <s-stack direction="inline" justifyContent="end">
        <s-button variant="primary" loading={save.isPending} disabled={!ready && config.enabled} onClick={() => save.mutate()}>
          Save checkout rates
        </s-button>
      </s-stack>
    </s-stack>
  );
}
