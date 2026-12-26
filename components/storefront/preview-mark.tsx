"use client";

import { createContext, useContext, type ReactNode } from "react";
import { sectionTitle, type LayoutSection } from "@/modules/storefront/layout/schema";
import type { PreviewEditMode } from "@/modules/storefront/preview";
import s from "./marketplace.module.css";

/** Set only inside the dashboard's Customize and page editor previews. The public store and other previews have none. */
const PreviewModeContext = createContext<PreviewEditMode | null>(null);
export const PreviewModeProvider = PreviewModeContext.Provider;

/** A click selects a section instead of using the store. */
export function usePreviewEditing() {
  return useContext(PreviewModeContext)?.edit ?? false;
}

/** The section being edited, or null outside an editor's Edit view. */
export function usePreviewSelected() {
  const mode = useContext(PreviewModeContext);
  return mode?.edit ? mode.selectedId : null;
}

type Marked = { section: LayoutSection; area?: undefined; label?: undefined } | { section?: undefined; area: "header" | "footer"; /** Leave out where it can't be edited. */ label?: string };

/** Marks what a click in the preview selects. The element takes no part in the layout, and outside an editor it is not there at all. */
export function PreviewMark({ section, area, label, children }: Marked & { children: ReactNode }) {
  const mode = useContext(PreviewModeContext);
  if (!mode) return children;
  return (
    <div
      className={s.previewMark}
      data-preview-section={section?.id}
      data-preview-area={area}
      data-preview-label={section ? sectionTitle(section) : label}
      data-editing={mode.edit || undefined}
      data-selected={(mode.edit && section && section.id === mode.selectedId) || undefined}
    >
      {children}
    </div>
  );
}
