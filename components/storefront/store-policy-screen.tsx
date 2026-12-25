"use client";

import type { CSSProperties } from "react";
import { StoreHeader } from "@/components/storefront/store-header";
import { StorefrontFooter } from "@/components/storefront/storefront-footer";
import type { StorePayload } from "@/components/storefront/store-types";
import { StoreBaseProvider } from "@/components/storefront/store-base";
import { darkSurface } from "@/modules/storefront/layout/contrast";
import { cn } from "@/lib/utils";
import premiumStyles from "./premium.module.css";

export function StorePolicyScreen({
  store,
  title,
  body,
  basePath,
}: {
  store: StorePayload;
  title: string;
  body: string;
  basePath?: string;
}) {
  const tokens = store.marketplace ? store.layout?.tokens : undefined;
  const dark = tokens && darkSurface(tokens);
  return (
    <StoreBaseProvider workspace={store.workspace} basePath={basePath}>
    <div
      className={cn("flex min-h-dvh w-full min-w-0 flex-col bg-zinc-50 text-zinc-950", dark && premiumStyles.policy)}
      data-surface={dark ? "dark" : undefined}
      style={dark ? ({ "--page": tokens.background, ...dark } as CSSProperties) : undefined}
    >
      <StoreHeader store={store} showSearch={false} showCart={false} />
      <article className="mx-auto w-full max-w-3xl min-w-0 flex-1 px-3 py-8 sm:px-5">
        <h1 className="text-2xl font-bold tracking-tight break-words sm:text-3xl">{title}</h1>
        <p className="mt-2 text-sm text-zinc-500">{store.storeName}</p>
        <div className="mt-6 whitespace-pre-wrap break-words text-sm leading-7 text-zinc-800 sm:text-base">
          {body}
        </div>
      </article>
      <StorefrontFooter footer={store.footer} />
    </div>
    </StoreBaseProvider>
  );
}
