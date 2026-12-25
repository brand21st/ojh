import { isChatGptOpenRouterModel } from "@/modules/openrouter/chatgpt-models";

const MAIN_MODEL = "openai/gpt-5.4-mini";
const BACKUP_MODEL = "openai/gpt-4.1-mini";

function modelFrom(value: string | undefined, fallback: string) {
  const model = value?.trim() ?? "";
  return isChatGptOpenRouterModel(model) ? model : fallback;
}

/**
 * [main, backup] models for Sidekick. Separate from the admin OpenRouter model, which serves the
 * other AI features. SIDEKICK_MODEL and SIDEKICK_FALLBACK_MODEL override the defaults.
 */
export function sidekickModels(): [string, string] {
  return [modelFrom(process.env.SIDEKICK_MODEL, MAIN_MODEL), modelFrom(process.env.SIDEKICK_FALLBACK_MODEL, BACKUP_MODEL)];
}
