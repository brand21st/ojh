// Temporary connection check. Sends no credentials, makes no booking, reads no
// app settings and takes no input. Safe to delete.
const tariff = "/v1/speed-post/tariffs?product-code=SP&weight=500&source-pincode=682001&destination-pincode=560001&length=10&width=10&height=10";
const login = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
const production = "https://app.indiapost.gov.in/beextcustomer";
const sandbox = "https://test.cept.gov.in/beextcustomer";
const targets = [
  ["production login, empty", production + "/v1/access/login", login],
  ["production price, no token", production + tariff, {}],
  ["sandbox login, empty", sandbox + "/v1/access/login", login],
  ["sandbox price, no token", sandbox + tariff, {}],
  ["control: India Post website", "https://www.indiapost.gov.in/", {}],
  ["control: other site", "https://www.postbus.in/api/health", {}],
];

async function probe([name, url, init]) {
  const started = Date.now();
  try {
    const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const text = await response.text();
    return { name, reached: true, status: response.status, type: response.headers.get("content-type"), server: response.headers.get("server"), ms: Date.now() - started, body: text.slice(0, 250) };
  } catch (error) {
    return { name, reached: false, error: error.cause?.code || error.name, detail: String(error.cause?.message || error.message).slice(0, 150), ms: Date.now() - started };
  }
}

export default async function handler(_request, response) {
  const results = await Promise.all(targets.map(probe));
  response.setHeader("cache-control", "no-store");
  response.status(200).json({ region: process.env.VERCEL_REGION || "local", at: new Date().toISOString(), results });
}
