// Nightly cleanup of old finished background jobs. The rules are in public.purge_finished_jobs.
// Counts only, unless PURGE_JOBS=delete is set. Coolify task, once a night:
//   PURGE_JOBS=delete node scripts/purge-jobs.mjs
// It stops after PURGE_MAX_SECONDS (240); the next run continues with whatever is left.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
  process.exit(1);
}

const remove = process.env.PURGE_JOBS === "delete";
const maxMs = (Number(process.env.PURGE_MAX_SECONDS) || 240) * 1000;
const pageSize = Number(process.env.PURGE_PAGE) || 5000;
const pauseMs = Number(process.env.PURGE_PAUSE_MS ?? 250);
const retryMs = Number(process.env.PURGE_RETRY_MS ?? 5000);

/** One page. A dropped connection or a busy database is tried again: repeating a page is safe. */
async function purgePage(p_after) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(`${url}/rest/v1/rpc/purge_finished_jobs`, {
        method: "POST",
        headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ p_after, p_page: pageSize, p_delete: remove }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 300)}`);
      return (await response.json())[0];
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryMs * attempt));
    }
  }
}

const started = Date.now();
const total = { scanned: 0, matched: 0, removed: 0 };
let after = "00000000-0000-0000-0000-000000000000";
let complete = false;

while (Date.now() - started < maxMs) {
  let page;
  try {
    page = await purgePage(after);
  } catch (error) {
    console.error(`purge_finished_jobs failed: ${error.message}`);
    console.error(JSON.stringify({ mode: remove ? "delete" : "count", ...total }));
    process.exitCode = 1;
    break;
  }
  if (!page?.scanned) {
    complete = true;
    break;
  }
  total.scanned += page.scanned;
  total.matched += page.matched;
  total.removed += page.removed;
  after = page.last_id;
  await new Promise((resolve) => setTimeout(resolve, pauseMs));
}

if (!process.exitCode) console.log(JSON.stringify({ mode: remove ? "delete" : "count", complete, ...total, seconds: Math.round((Date.now() - started) / 1000) }));
