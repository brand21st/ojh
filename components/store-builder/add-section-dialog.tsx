"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { offeredPicks, PICK_GROUPS, sectionDescription, type SectionContext, type SectionPick } from "@/modules/storefront/layout/section-picks";
import type { LayoutSection, SectionType } from "@/modules/storefront/layout/schema";
import { focusFirst } from "./parts";
import { SectionPicture } from "./section-picture";
import styles from "./store-builder.module.css";

/** The button that opens the window, which gets the keyboard back. */
export const ADD_SECTION_ID = "add-section";

/** Shows every section that can be added before it is added. */
export function AddSectionDialog({ open, onOpenChange, types, context, sections, onPick }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  types: SectionType[];
  context: SectionContext;
  sections: LayoutSection[];
  onPick: (pick: SectionPick) => void;
}) {
  const picks = offeredPicks(types, context, sections);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-w-3xl flex-col gap-0 overflow-hidden p-0" onCloseAutoFocus={(event) => { event.preventDefault(); focusFirst(ADD_SECTION_ID); }}>
        <DialogHeader className="border-b border-border px-5 py-4 pr-12">
          <DialogTitle>Add a section</DialogTitle>
          <DialogDescription>Pick one to add it and open its settings. You can move it afterwards.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
          {PICK_GROUPS.map((group) => {
            const inGroup = picks.filter((pick) => pick.group === group);
            const groupId = `add-section-${group.toLowerCase()}`;
            return inGroup.length ? (
              <section key={group} aria-labelledby={groupId}>
                <h3 id={groupId} className="text-xs font-semibold text-muted">{group}</h3>
                <ul className={styles.picks}>
                  {inGroup.map((pick) => (
                    <li key={pick.key}>
                      <button type="button" className={`${styles.pick} ${styles.plays}`} aria-labelledby={`pick-${pick.key}`} aria-describedby={`pick-${pick.key}-about`} onClick={() => onPick(pick)}>
                        <span aria-hidden className={styles.stage}><SectionPicture name={pick.key} /></span>
                        <span id={`pick-${pick.key}`} className="mt-2 block text-xs font-semibold text-ink">{pick.label}</span>
                        <span id={`pick-${pick.key}-about`} className="mt-0.5 block text-[11px] leading-4 text-muted">{pick.settings ? pick.description : sectionDescription(pick.type, context)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null;
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
