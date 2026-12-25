/**
 * Import this before anything else. It replaces every server setting the reply code reads and closes the network,
 * so that a scoring run can never reach a database, not even when the shell holds real settings.
 */
import { randomBytes } from "node:crypto";

const DATABASE = "http://eval.invalid";
const AI = "https://openrouter.ai/api/v1/chat/completions";

for (const name of Object.keys(process.env)) {
  if (/SUPABASE|DATABASE|POSTGRES|REDIS|POSTBUS_|^SHOPIFY|^INSTAGRAM_APP/.test(name)) delete process.env[name];
}
Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: DATABASE,
  SUPABASE_SERVICE_ROLE_KEY: "eval",
  INTEGRATION_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  NEXT_PUBLIC_APP_URL: "https://www.postbus.in",
});

const realFetch = globalThis.fetch;
let paid = false;
/** Without this no request leaves the computer. */
export const allowPaidCalls = () => {
  paid = true;
};

globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith(`${DATABASE}/rest/v1/platform_settings?`)) {
    // The AI must look switched on. The key here is not a real one; the script passes the real one itself.
    const { encryptSecret } = await import("../lib/security/crypto");
    return Response.json([{ openrouter_enabled: true, encrypted_openrouter_api_key: encryptSecret("not-a-key") }]);
  }
  if (paid && url === AI) return realFetch(input, init);
  throw new Error("The scoring script does not allow this request.");
};
