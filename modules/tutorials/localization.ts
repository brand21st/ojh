import type { SupabaseClient } from "@supabase/supabase-js";
import { parseTutorialVideo, type ParsedTutorialVideo } from "@/modules/tutorials/video";

export const TUTORIAL_LANGUAGES = ["en", "ml", "hi", "ta"] as const;
export type TutorialLanguage = (typeof TUTORIAL_LANGUAGES)[number];

export const TUTORIAL_LANGUAGE_LABELS: Record<TutorialLanguage, string> = {
  en: "English",
  ml: "മലയാളം",
  hi: "हिन्दी",
  ta: "தமிழ்",
};

export type TutorialLocalization = {
  language: TutorialLanguage;
  title: string;
  description: string | null;
  youtubeUrl: string;
  status: "draft" | "published";
};

export type LocalizableTutorial = {
  title: string;
  description: string | null;
  /** The base tutorial video, treated as English. */
  youtubeUrl: string;
  localizations: TutorialLocalization[];
};

export type PickedLocalization = {
  language: TutorialLanguage;
  title: string;
  description: string | null;
  /** null means "show the text card": never render an empty or broken player. */
  video: ParsedTutorialVideo | null;
  fellBack: boolean;
  available: TutorialLanguage[];
};

export function isTutorialLanguage(value: unknown): value is TutorialLanguage {
  return typeof value === "string" && (TUTORIAL_LANGUAGES as readonly string[]).includes(value);
}

type Candidate = { language: TutorialLanguage; title: string; description: string | null; video: ParsedTutorialVideo };

/** requested → en → first published language → base tutorial text with no video. */
export function pickLocalization(tutorial: LocalizableTutorial, requested: TutorialLanguage): PickedLocalization {
  const candidates = new Map<TutorialLanguage, Candidate>();
  for (const row of tutorial.localizations) {
    if (row.status !== "published" || !isTutorialLanguage(row.language)) continue;
    const video = parseTutorialVideo(row.youtubeUrl);
    if (video) candidates.set(row.language, { language: row.language, title: row.title, description: row.description, video });
  }
  if (!candidates.has("en")) {
    const base = parseTutorialVideo(tutorial.youtubeUrl);
    if (base) candidates.set("en", { language: "en", title: tutorial.title, description: tutorial.description, video: base });
  }
  const available = TUTORIAL_LANGUAGES.filter((lang) => candidates.has(lang));
  const chosen = candidates.get(requested) ?? candidates.get("en") ?? candidates.get(available[0]);
  if (!chosen) {
    return { language: "en", title: tutorial.title, description: tutorial.description, video: null, fellBack: requested !== "en", available };
  }
  return { ...chosen, fellBack: chosen.language !== requested, available };
}

type TutorialDbRow = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  youtube_url: string;
  step_key: string | null;
  sort_order: number;
};

type LocalizationDbRow = {
  tutorial_id: string;
  language: string;
  title: string;
  description: string | null;
  youtube_url: string;
  status: "draft" | "published";
};

export type StepTutorial = PickedLocalization & { id: string; slug: string; stepKey: string };

/**
 * Published tutorials linked to onboarding steps, resolved to one language each.
 * Uses the caller's client so RLS hides drafts and inactive categories.
 */
export async function listStepTutorials(
  supabase: SupabaseClient,
  language: TutorialLanguage,
  stepKey?: string
): Promise<StepTutorial[]> {
  let query = supabase
    .from("tutorials")
    .select("id, slug, title, description, youtube_url, step_key, sort_order")
    .eq("status", "published")
    .not("step_key", "is", null)
    .order("sort_order", { ascending: true })
    .limit(50);
  if (stepKey) query = query.eq("step_key", stepKey);
  const { data: tutorials, error } = await query;
  if (error || !tutorials?.length) return [];
  const rows = tutorials as TutorialDbRow[];
  const { data: locs } = await supabase
    .from("tutorial_localizations")
    .select("tutorial_id, language, title, description, youtube_url, status")
    .in(
      "tutorial_id",
      rows.map((row) => row.id)
    );
  const byTutorial = new Map<string, TutorialLocalization[]>();
  for (const loc of (locs ?? []) as LocalizationDbRow[]) {
    if (!isTutorialLanguage(loc.language)) continue;
    const list = byTutorial.get(loc.tutorial_id) ?? [];
    list.push({ language: loc.language, title: loc.title, description: loc.description, youtubeUrl: loc.youtube_url, status: loc.status });
    byTutorial.set(loc.tutorial_id, list);
  }
  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    stepKey: row.step_key ?? "",
    ...pickLocalization(
      { title: row.title, description: row.description, youtubeUrl: row.youtube_url, localizations: byTutorial.get(row.id) ?? [] },
      language
    ),
  }));
}
