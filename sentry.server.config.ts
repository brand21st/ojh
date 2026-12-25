// This file configures the initialization of Sentry on the server.
// The config you add here will be used whenever the server handles a request.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { DATA_COLLECTION, isLocalServer, TRACES_SAMPLE_RATE } from "@/lib/observability/sentry-options";

Sentry.init({
  dsn: "https://477292c3c3bac25e635eba09818cdb2d@o4512222663737344.ingest.us.sentry.io/4512222669897728",
  enabled: !isLocalServer(process.env.NODE_ENV, process.platform),

  tracesSampleRate: TRACES_SAMPLE_RATE,

  dataCollection: DATA_COLLECTION,
});
