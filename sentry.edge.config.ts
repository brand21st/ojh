// This file configures the initialization of Sentry for edge features (middleware, edge routes, and so on).
// The config you add here will be used whenever one of the edge features is loaded.
// Note that this config is unrelated to the Vercel Edge Runtime and is also required when running locally.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import {
  dropSpanQueries,
  dropUrlQueries,
  isLocalServer,
  SENTRY_DATA_COLLECTION,
  TRACES_SAMPLE_RATE,
} from "@/lib/observability/sentry-options";

Sentry.init({
  dsn: "https://477292c3c3bac25e635eba09818cdb2d@o4512222663737344.ingest.us.sentry.io/4512222669897728",
  // The edge runtime has no process.platform.
  enabled: !isLocalServer(process.env.NODE_ENV, undefined),

  tracesSampleRate: TRACES_SAMPLE_RATE,

  dataCollection: SENTRY_DATA_COLLECTION,
  beforeSendSpan: dropSpanQueries,
  beforeSend: dropUrlQueries,
});
