// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import {
  dropExtensionErrors,
  isLocalBrowser,
  isShopifyEmbeddedPath,
  TRACES_SAMPLE_RATE,
} from "@/lib/observability/sentry-options";

// Inside Shopify Admin (the embedded app) never record sessions:
// pages show customer names and addresses, and the App Store requires that data stays put.
const isShopifyEmbedded = typeof window !== "undefined" && isShopifyEmbeddedPath(window.location.pathname);

Sentry.init({
  dsn: "https://477292c3c3bac25e635eba09818cdb2d@o4512222663737344.ingest.us.sentry.io/4512222669897728",
  enabled: typeof window !== "undefined" && !isLocalBrowser(window.location.hostname, process.env.NODE_ENV),
  beforeSend: dropExtensionErrors,

  // Add optional integrations for additional features
  integrations: isShopifyEmbedded ? [] : [Sentry.replayIntegration()],

  tracesSampleRate: TRACES_SAMPLE_RATE,

  // Define how likely Replay events are sampled.
  // This sets the sample rate to be 10%. You may want this to be 100% while
  // in development and sample at a lower rate in production
  replaysSessionSampleRate: isShopifyEmbedded ? 0 : 0.1,

  // Define how likely Replay events are sampled when an error occurs.
  replaysOnErrorSampleRate: isShopifyEmbedded ? 0 : 1.0,

  dataCollection: {
    // To disable sending user data and HTTP bodies, uncomment the lines below. For more info visit:
    // https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/#dataCollection
    // userInfo: false,
    // httpBodies: [],
  },
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
