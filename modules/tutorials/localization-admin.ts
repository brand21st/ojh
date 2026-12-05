import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { isStepKey } from "@/modules/onboarding/steps";
import { isTutorialLanguage, TUTORIAL_LANGUAGES, type TutorialLanguage } from "@/modules/tutorials/localization";
import { parseTutorialVideo, TUTORIAL_VIDEO_URL_ERROR } from "@/modules/tutorials/video";

export const localizationBodySchema = z
  .object({
    title: z.string().trim().min(2).max(160),
    description: z.string().trim().max(2000).nullable().optional(),
    youtubeUrl: z.string().trim().min(8).max(500),
    status: z.enum(["draft", "published"]),
  })
  .strict();

export const stepKeyBodySchema = z.object({ stepKey: z.string().nullable() }).strict();

export type AdminTutorialLocalizations = {
  tutorialId: string;
  stepKey: string | null;
  localizations: Array<{
    language: TutorialLanguage;
    title: string;
    description: string | null;
    youtubeUrl: string;
    status: "draft" | "published";
    updatedAt: string;
  }>;
};

function fail(message: string): never {
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, message);
}

export function requireLanguage(value: string | undefined): TutorialLanguage {
  if (!isTutorialLanguage(value)) fail(`Language must be one of ${TUTORIAL_LANGUAGES.join(", ")}.`);
  return value;
}

export async function getTutorialLocalizations(admin: SupabaseClient, tutorialId: string): Promise<AdminTutorialLocalizations> {
  const [{ data: tutorial, error }, { data: rows }] = await Promise.all([
    admin.from("tutorials").select("id, step_key").eq("id", tutorialId).maybeSingle(),
    admin
      .from("tutorial_localizations")
      .select("language, title, description, youtube_url, status, updated_at")
      .eq("tutorial_id", tutorialId)
      .order("language"),
  ]);
  if (error || !tutorial) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Tutorial not found.");
  return {
    tutorialId,
    stepKey: (tutorial as { step_key: string | null }).step_key,
    localizations: ((rows ?? []) as Array<Record<string, string | null>>)
      .filter((row) => isTutorialLanguage(row.language))
      .map((row) => ({
        language: row.language as TutorialLanguage,
        title: row.title ?? "",
        description: row.description,
        youtubeUrl: row.youtube_url ?? "",
        status: row.status === "published" ? "published" : "draft",
        updatedAt: row.updated_at ?? "",
      })),
  };
}

export async function upsertTutorialLocalization(
  admin: SupabaseClient,
  tutorialId: string,
  language: TutorialLanguage,
  body: z.infer<typeof localizationBodySchema>
) {
  if (!parseTutorialVideo(body.youtubeUrl)) fail(TUTORIAL_VIDEO_URL_ERROR);
  const { error } = await admin.from("tutorial_localizations").upsert(
    {
      tutorial_id: tutorialId,
      language,
      title: body.title,
      description: body.description ?? null,
      youtube_url: body.youtubeUrl,
      status: body.status,
    },
    { onConflict: "tutorial_id,language" }
  );
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not save the language version.");
  return getTutorialLocalizations(admin, tutorialId);
}

export async function deleteTutorialLocalization(admin: SupabaseClient, tutorialId: string, language: TutorialLanguage) {
  await admin.from("tutorial_localizations").delete().eq("tutorial_id", tutorialId).eq("language", language);
  return getTutorialLocalizations(admin, tutorialId);
}

export async function setTutorialStepKey(admin: SupabaseClient, tutorialId: string, stepKey: string | null) {
  if (stepKey !== null && !isStepKey(stepKey)) fail("Unknown onboarding step.");
  const { error } = await admin.from("tutorials").update({ step_key: stepKey }).eq("id", tutorialId);
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not link the tutorial to the step.");
  return getTutorialLocalizations(admin, tutorialId);
}
