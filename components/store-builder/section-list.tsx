"use client";

import { useState, type DragEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { SECTION_LABELS, SINGLETON_SECTIONS, makeSection, sectionTitle, type LayoutSection, type SectionType } from "@/modules/storefront/layout/schema";

export type SectionContext = "home" | "page";

const HERO_DESCRIPTIONS: Record<LayoutSection<"hero">["settings"]["style"], string> = {
  covers: SECTION_LABELS.hero.description,
  intro: "Your headline with a few product photos. Covers are not used.",
  split: "Your headline beside one photo: your live cover’s, or a product photo when there is none.",
  statement: "A giant headline with one photo: your live cover’s, or a product photo when there is none.",
  profile: "Your logo, counts and a short bio. Covers are not used.",
  moving: "Large photos that change. Covers are not used, and your product photos show when you add none.",
  duo: "Two photos beside your text. Covers are not used, and your product photos show when you add none.",
};

/** Covers never show on a page, so its hero is described without them. A section that exists is described by its style. */
export function sectionDescription(type: SectionType, context: SectionContext, section?: LayoutSection) {
  if (type !== "hero") return SECTION_LABELS[type].description;
  return context === "page" ? "A headline with a photo and a button." : HERO_DESCRIPTIONS[(section as LayoutSection<"hero"> | undefined)?.settings.style ?? "covers"];
}

/** The ordered section list of the home page or a website page. */
export function SectionList({
  sections,
  types,
  max,
  title,
  intro,
  context = "home",
  canWrite,
  onChange,
  onSelect,
}: {
  sections: LayoutSection[];
  /** Types the add menu can offer. */
  types: SectionType[];
  max: number;
  title: string;
  intro: ReactNode;
  context?: SectionContext;
  canWrite: boolean;
  onChange: (sections: LayoutSection[]) => void;
  onSelect: (id: string) => void;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const addable = types.filter((type) => type !== "catalog" && !(SINGLETON_SECTIONS.includes(type) && sections.some((s) => s.type === type)));

  function move(index: number, to: number) {
    if (to < 0 || to >= sections.length || index === to) return;
    const next = [...sections];
    const [moved] = next.splice(index, 1);
    next.splice(to, 0, moved);
    onChange(next);
  }
  function addSection(type: SectionType) {
    if (sections.length >= max) return;
    const section = makeSection(type);
    const catalogIndex = sections.findIndex((s) => s.type === "catalog");
    const next = [...sections];
    next.splice(catalogIndex === -1 ? next.length : catalogIndex, 0, section);
    onChange(next);
    onSelect(section.id);
  }
  function onDrop(event: DragEvent, targetId: string) {
    event.preventDefault();
    if (!dragId || !canWrite) return;
    move(sections.findIndex((s) => s.id === dragId), sections.findIndex((s) => s.id === targetId));
    setDragId(null);
  }

  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <h3 id="sections-title" className="text-sm font-semibold">{title}</h3>
        <span className="text-[11px] tabular-nums text-muted">{sections.length}/{max}</span>
      </div>
      <p className="mt-1 text-xs text-muted">{intro}</p>
      <ol className="mt-3 space-y-1">
        {sections.map((section, index) => (
          <li
            key={section.id}
            draggable={canWrite}
            onDragStart={() => setDragId(section.id)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => onDrop(event, section.id)}
            onDragEnd={() => setDragId(null)}
            className={cn("flex min-h-11 items-center gap-1 rounded-lg border border-border bg-card px-1.5 py-1", dragId === section.id && "opacity-50", !section.visible && "bg-surface-soft")}
          >
            <GripVertical className="size-4 shrink-0 cursor-grab text-muted" aria-hidden />
            <button type="button" className="min-w-0 flex-1 truncate rounded px-1 py-1 text-left text-xs font-medium hover:underline focus-visible:outline-2 focus-visible:outline-brand" onClick={() => onSelect(section.id)}>
              <span className={cn(!section.visible && "text-muted line-through")}>{sectionTitle(section)}</span>
              <span className="block truncate text-[11px] font-normal text-muted">{SECTION_LABELS[section.type].label}</span>
            </button>
            <Button type="button" size="icon-xs" variant="ghost" aria-label={`Move ${sectionTitle(section)} up`} disabled={!canWrite || index === 0} onClick={() => move(index, index - 1)}><ArrowUp /></Button>
            <Button type="button" size="icon-xs" variant="ghost" aria-label={`Move ${sectionTitle(section)} down`} disabled={!canWrite || index === sections.length - 1} onClick={() => move(index, index + 1)}><ArrowDown /></Button>
            {section.type !== "catalog" ? (
              <>
                <Button type="button" size="icon-xs" variant="ghost" disabled={!canWrite} aria-pressed={!section.visible} aria-label={section.visible ? `Hide ${sectionTitle(section)}` : `Show ${sectionTitle(section)}`}
                  onClick={() => onChange(sections.map((s) => (s.id === section.id ? { ...s, visible: !s.visible } : s)))}>
                  {section.visible ? <Eye /> : <EyeOff />}
                </Button>
                <Button type="button" size="icon-xs" variant="ghost" disabled={!canWrite} aria-label={`Remove ${sectionTitle(section)}`} onClick={() => onChange(sections.filter((s) => s.id !== section.id))}><Trash2 /></Button>
              </>
            ) : <span className="w-14 shrink-0 text-center text-[10px] text-muted">Required</span>}
          </li>
        ))}
      </ol>
      {canWrite ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="xs" variant="secondary" className="mt-3" disabled={sections.length >= max}><Plus />Add section</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
            {addable.map((type) => (
              <DropdownMenuItem key={type} onSelect={() => addSection(type)} className="flex-col items-start gap-0">
                <span className="text-xs font-medium">{SECTION_LABELS[type].label}</span>
                <span className="text-[11px] text-muted">{sectionDescription(type, context)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
}
