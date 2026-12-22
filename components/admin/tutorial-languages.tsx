"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { STEP_META } from "@/components/onboarding/step-meta";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError, api } from "@/lib/hooks/use-api";
import { STEP_KEYS } from "@/modules/onboarding/steps";
import { TUTORIAL_LANGUAGE_LABELS, TUTORIAL_LANGUAGES, type TutorialLanguage } from "@/modules/tutorials/localization";
import type { AdminTutorialLocalizations } from "@/modules/tutorials/localization-admin";
import { parseTutorialVideo } from "@/modules/tutorials/video";

type Draft = { title: string; youtubeUrl: string; status: "draft" | "published" };

/**
 * Language versions (EN/ML/HI/TA) and onboarding step link for one tutorial. Hidden when smart
 * onboarding is off (the API answers 404). Each language has its own draft/published state.
 */
export function TutorialLanguagesPanel({ tutorialId }: { tutorialId: string }) {
  const client = useQueryClient();
  const key = ["admin", "tutorial-localizations", tutorialId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<AdminTutorialLocalizations>(`/api/admin/tutorials/${tutorialId}/localizations`),
    retry: false,
  });
  const [language, setLanguage] = useState<TutorialLanguage>("ml");
  const [drafts, setDrafts] = useState<Partial<Record<TutorialLanguage, Draft>>>({});

  const existing = query.data?.localizations.find((l) => l.language === language);
  const draft: Draft = drafts[language] ?? {
    title: existing?.title ?? "",
    youtubeUrl: existing?.youtubeUrl ?? "",
    status: existing?.status ?? "draft",
  };
  const setDraft = (patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [language]: { ...draft, ...patch } }));
  const onSaved = (data: AdminTutorialLocalizations) => {
    client.setQueryData(key, data);
    setDrafts((d) => ({ ...d, [language]: undefined }));
  };

  const save = useMutation({
    mutationFn: () =>
      api<AdminTutorialLocalizations>(`/api/admin/tutorials/${tutorialId}/localizations/${language}`, {
        method: "PUT",
        body: JSON.stringify(draft),
      }),
    onSuccess: (data) => {
      onSaved(data);
      toast.success(`${TUTORIAL_LANGUAGE_LABELS[language]} version saved.`);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not save."),
  });
  const remove = useMutation({
    mutationFn: () =>
      api<AdminTutorialLocalizations>(`/api/admin/tutorials/${tutorialId}/localizations/${language}`, { method: "DELETE" }),
    onSuccess: onSaved,
  });
  const link = useMutation({
    mutationFn: (stepKey: string | null) =>
      api<AdminTutorialLocalizations>(`/api/admin/tutorials/${tutorialId}/step-key`, {
        method: "PATCH",
        body: JSON.stringify({ stepKey }),
      }),
    onSuccess: (data) => client.setQueryData(key, data),
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not link."),
  });

  if (query.error instanceof ApiError && query.error.status === 404) return null;
  if (!query.data) return null;

  const validUrl = Boolean(parseTutorialVideo(draft.youtubeUrl));

  return (
    <div className="space-y-4 rounded-xl border border-border p-4">
      <div className="space-y-2">
        <Label htmlFor="tutorial-step-link">Show on onboarding step</Label>
        <Select value={query.data.stepKey ?? "none"} onValueChange={(v) => link.mutate(v === "none" ? null : v)}>
          <SelectTrigger id="tutorial-step-link">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Not linked</SelectItem>
            {STEP_KEYS.map((k) => (
              <SelectItem key={k} value={k}>
                {STEP_META[k].title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium text-ink">Language versions</p>
        <p className="text-xs text-muted">
          The main video counts as English. Merchants see their language when it is published, otherwise English.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {TUTORIAL_LANGUAGES.map((lang) => {
            const loc = query.data.localizations.find((l) => l.language === lang);
            return (
              <button
                key={lang}
                type="button"
                onClick={() => setLanguage(lang)}
                aria-pressed={language === lang}
                className={`rounded-full border px-3 py-1 text-xs ${language === lang ? "border-brand bg-rose-50 dark:bg-brand/10" : "border-border"}`}
              >
                {TUTORIAL_LANGUAGE_LABELS[lang]}{" "}
                {loc ? <Badge variant={loc.status === "published" ? "success" : "default"}>{loc.status}</Badge> : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-3">
        <Input aria-label="Localized title" placeholder="Title in this language" value={draft.title} onChange={(e) => setDraft({ title: e.target.value })} />
        <Input aria-label="Localized video URL" placeholder="YouTube / Vimeo URL" value={draft.youtubeUrl} onChange={(e) => setDraft({ youtubeUrl: e.target.value })} />
        <div className="flex flex-wrap items-center gap-2">
          <Select value={draft.status} onValueChange={(v) => setDraft({ status: v as Draft["status"] })}>
            <SelectTrigger className="w-36" aria-label="Language version status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="published">Published</SelectItem>
            </SelectContent>
          </Select>
          <Button type="button" size="sm" disabled={save.isPending || draft.title.trim().length < 2 || !validUrl} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save language"}
          </Button>
          {existing ? (
            <Button type="button" size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Remove
            </Button>
          ) : null}
          {draft.youtubeUrl && !validUrl ? <span className="text-xs text-error">Not a supported video URL.</span> : null}
        </div>
      </div>
    </div>
  );
}
