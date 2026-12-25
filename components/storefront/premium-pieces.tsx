import { useState, type CSSProperties } from "react";
import type { Photo } from "./premium-content";
import s from "./premium.module.css";
import { usePreviewEditing } from "./preview-mark";
import { widestWord } from "./word-width";

/** What the premium sections have in common. */

/** Stands in for a section that shoppers don't see yet. Only in an editor. */
export function EmptySection({ label, hint }: { label: string; hint: string }) {
  return usePreviewEditing() ? <div className={s.empty}><strong>{label}</strong><span>{hint}</span></div> : null;
}

/** Leaves out the photos that turn out not to load. */
export function useWorking<T extends Photo>(photos: T[]) {
  const [failed, setFailed] = useState<string[]>([]);
  return { working: photos.filter((photo) => !failed.includes(photo.url)), fail: (url: string) => setFailed((current) => [...current, url]) };
}

const LONG_TITLE = 32;
/** So that large text takes the size its widest word needs. */
export const widest = (text: string) => ({ "--widest": widestWord(text) }) as CSSProperties;
/** For a large heading (.heroTitle), so that it takes the size its words need. */
export const titleFit = (title: string) => ({ "data-long": title.length > LONG_TITLE ? "" : undefined, style: widest(title) });

/** Every word rises from behind an edge. */
export function LiftedWords({ text }: { text: string }) {
  return text.split(/\s+/).filter(Boolean).map((word, index) => (
    <span key={index}>{index ? " " : null}<span className={s.word}><span style={{ "--at": Math.min(index, 5) } as CSSProperties}>{word}</span></span></span>
  ));
}
