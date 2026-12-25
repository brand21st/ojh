import { readFile } from "fs/promises";
import path from "path";
import { merchantOpenApiDocument, merchantOpenApiYaml } from "@/modules/merchant-api/openapi-document";
import { postbusSkillMarkdown } from "@/modules/merchant-api/skill";

const FILES: Record<string, string> = {
  "openapi.yaml": "generated",
  "openapi.json": "generated",
  "postbus-skill.md": "generated",
  "POSTBUS_API_REFERENCE.md": "POSTBUS_API_REFERENCE.md",
  "POSTBUS_AI_INTEGRATION_GUIDE.md": "POSTBUS_AI_INTEGRATION_GUIDE.md",
  "GOOGLE_APPS_SCRIPT_EXAMPLE.md": "GOOGLE_APPS_SCRIPT_EXAMPLE.md",
};

export function merchantDocNames() {
  return Object.keys(FILES);
}

export async function readMerchantDoc(name: string) {
  if (name === "openapi.json") return JSON.stringify(merchantOpenApiDocument(), null, 2);
  if (name === "openapi.yaml") return merchantOpenApiYaml();
  if (name === "postbus-skill.md") return postbusSkillMarkdown();
  const file = FILES[name];
  if (!file || file === "generated") return null;
  const full = path.join(process.cwd(), "docs", "merchant-api", file);
  return readFile(full, "utf8");
}
