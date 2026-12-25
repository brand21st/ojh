// Scheduled entrypoint for the Instagram minute job: missed events and replies, token renewal, deletion of old data.
// Coolify: one task on the web container, `* * * * *`:
//   node scripts/instagram-cron.mjs

const port = process.env.PORT || "3000";
const base = process.env.JOB_RUNNER_URL || `http://127.0.0.1:${port}`;
const secret = process.env.CRON_SECRET;

if (!secret) {
  console.error("CRON_SECRET is not set.");
  process.exit(1);
}

const response = await fetch(`${base}/api/cron/instagram`, {
  method: "POST",
  headers: { authorization: `Bearer ${secret}` },
});

console.log(`${response.status} ${await response.text()}`);

if (!response.ok) {
  process.exit(1);
}
