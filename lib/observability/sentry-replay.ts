import type { replayIntegration } from "@sentry/nextjs";
import { dropQuery, withoutQuery } from "@/lib/observability/sentry-options";

/**
 * Session recordings hide text and inputs, but not addresses: the page's own, those it calls and
 * those its links point to. Sellers search by phone number, so the queries hold customer details.
 */
type Fields = Record<string, unknown>;
type RecordedNode = { tagName?: string; attributes?: Fields; childNodes?: RecordedNode[] };
type RecordedEvent = { type?: number; data?: unknown };
type RecordingPlugin = { eventProcessor: <T extends RecordedEvent>(event: T) => T };
type ReplayOptions = NonNullable<Parameters<typeof replayIntegration>[0]>;
type ReplayIntegration = ReturnType<typeof replayIntegration>;

const FULL_SNAPSHOT = 2;
const INCREMENTAL_SNAPSHOT = 3;
const PAGE_ADDRESS = 4;

/** Our own pages keep the path. Elsewhere only the site is kept: `wa.me/<phone>` has the number in the path. */
function linkTarget(value: string): string {
  if (value.startsWith("#")) return value;
  try {
    const url = new URL(value, window.location.href);
    if (url.origin === window.location.origin) return url.origin + url.pathname;
    return /^https?:$/.test(url.protocol) ? url.origin : url.protocol;
  } catch {
    return "";
  }
}

function cleanAttributes(attributes: Fields | undefined) {
  dropQuery(attributes, ["src", "rr_src", "action", "formaction", "xlink:href"]);
  if (attributes && typeof attributes.href === "string") attributes.href = linkTarget(attributes.href);
}

function cleanNode(root: RecordedNode | undefined) {
  const nodes = root ? [root] : [];
  for (let node = nodes.pop(); node; node = nodes.pop()) {
    // Playback needs the full address of a stylesheet.
    if (!(node.tagName === "link" && node.attributes?.rel === "stylesheet")) cleanAttributes(node.attributes);
    for (const child of node.childNodes ?? []) nodes.push(child);
  }
}

/** Runs on every screen event before it is stored. */
export function cleanRecordedScreen<T extends RecordedEvent>(event: T): T {
  const data = event.data as
    | (Fields & { node?: RecordedNode; adds?: Array<{ node?: RecordedNode }>; attributes?: Array<{ attributes?: Fields }> })
    | undefined;
  if (event.type === PAGE_ADDRESS) dropQuery(data, ["href"]);
  if (event.type === FULL_SNAPSHOT) cleanNode(data?.node);
  if (event.type === INCREMENTAL_SNAPSHOT) {
    for (const added of data?.adds ?? []) cleanNode(added.node);
    for (const changed of data?.attributes ?? []) cleanAttributes(changed.attributes);
  }
  return event;
}

/** Runs on the timeline: page changes, requests and clicks. */
export function cleanRecordedStep<T extends { data: { payload?: unknown } }>(event: T): T {
  const payload = event.data.payload as (Fields & { data?: Fields }) | undefined;
  dropQuery(payload, ["description"]);
  dropQuery(payload?.data, ["url", "from", "to", "previous"]);
  return event;
}

/** Runs on the summary sent with each part of a recording. */
export function cleanRecordingSummary<T extends { type?: string; request?: { url?: string } }>(event: T): T {
  if (event.type !== "replay_event") return event;
  dropQuery(event.request, ["url"]);
  const summary = event as { urls?: string[]; segment_names?: string[] };
  summary.urls = summary.urls?.map(withoutQuery);
  summary.segment_names = summary.segment_names?.map(withoutQuery);
  return event;
}

/**
 * Sentry has no setting that covers screen events, so the recorder's own plugin list is used.
 * If an SDK update moves it, nothing is recorded, rather than recording customer details.
 */
export function privateReplay(createReplay: (options: ReplayOptions) => ReplayIntegration) {
  const replay = createReplay({ beforeAddRecordingEvent: cleanRecordedStep });
  const recorder = (replay as unknown as { _recordingOptions?: { plugins?: RecordingPlugin[] } })._recordingOptions;
  if (!recorder) return [];
  recorder.plugins = [...(recorder.plugins ?? []), { eventProcessor: cleanRecordedScreen }];
  return [replay, { name: "PrivateReplay", processEvent: cleanRecordingSummary }];
}
