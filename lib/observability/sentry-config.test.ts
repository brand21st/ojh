import { beforeEach, expect, it, vi } from "vitest";

const init = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({ init, replayIntegration: () => ({}), captureRouterTransitionStart: () => undefined }));

beforeEach(() => {
  init.mockClear();
  vi.resetModules();
});

// Instagram's messages, orders and addresses arrive as request bodies, and Sentry attaches bodies unless told not to.
it.each([
  ["server", () => import("@/sentry.server.config")],
  ["edge", () => import("@/sentry.edge.config")],
  ["browser", () => import("@/instrumentation-client")],
])("never sends request bodies or local variables to Sentry (%s)", async (_name, load) => {
  await load();
  expect(init).toHaveBeenCalledOnce();
  expect(init.mock.calls[0][0].dataCollection).toMatchObject({ httpBodies: [], stackFrameVariables: false });
});
