"use client";

import { useEffect, useRef, useState } from "react";
import { PreviewModeProvider } from "@/components/storefront/preview-mark";
import { StoreApp } from "@/components/storefront/store-app";
import { StoreSkeleton } from "@/components/storefront/store-skeleton";
import type { StoreMotionHandle } from "@/components/storefront/store-motion";
import { loadParts } from "@/components/storefront/store-parts";
import type { StorePayload } from "@/components/storefront/store-types";
import { isPreviewModeMessage, isPreviewPlayMessage, isStorePreviewMessage, STORE_PREVIEW_READY, STORE_PREVIEW_SELECT, type PreviewEditMode, type PreviewTarget } from "@/modules/storefront/preview";

const MARK = "[data-preview-section], [data-preview-area]";
const FORM_CONTROL = "input, select, textarea";
const LABEL_HEIGHT = 20;
/** The longest the builder keeps its skeleton for a slow download. */
const READY_WITHIN_MS = 5_000;

const markAt = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>(MARK) : null);
const markOf = (id: string) => [...document.querySelectorAll<HTMLElement>("[data-preview-section]")].find((mark) => mark.dataset.previewSection === id);

function targetOf({ dataset }: HTMLElement): PreviewTarget {
  return dataset.previewSection ? { area: "section", id: dataset.previewSection } : { area: dataset.previewArea as "header" | "footer" };
}

/** Where a mark is on screen. It has no box of its own, and none at all when its section shows nothing. */
function boxOf(mark: HTMLElement) {
  const boxes = [...mark.children].filter((child) => !child.classList.contains("sr-only")).map((child) => child.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((box) => box.left));
  return { left, top: Math.min(...boxes.map((box) => box.top)), bottom: Math.max(...boxes.map((box) => box.bottom)), width: Math.max(...boxes.map((box) => box.right)) - left };
}

/** The store header stays on top while the page scrolls. */
const headerBottom = () => Math.max(0, document.querySelector("[data-preview-area=header] > header")?.getBoundingClientRect().bottom ?? 0);
const headerHeight = () => document.querySelector("[data-preview-area=header] > header")?.getBoundingClientRect().height ?? 0;

/** Scrolls this window only: scrollIntoView would move the dashboard around the frame too. */
function scrollToSection(id: string) {
  const mark = markOf(id);
  const box = mark && boxOf(mark);
  if (!box) return false;
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
  window.scrollTo({ top: Math.max(0, window.scrollY + box.top - headerHeight() - 12), behavior });
  return true;
}

/** The name of the section that is pointed at, or else of the selected one. Laid over the store, so nothing moves. */
function MarkName({ pointed, selectedId }: { pointed: HTMLElement | null; selectedId: string | null }) {
  const label = useRef<HTMLDivElement>(null);
  // After every render, because the store under it can have changed.
  useEffect(() => {
    const element = label.current;
    if (!element) return;
    const mark = pointed?.isConnected && pointed.dataset.previewLabel ? pointed : selectedId ? markOf(selectedId) : null;
    function place() {
      const box = mark && boxOf(mark);
      const covered = mark?.dataset.previewArea === "header" ? 0 : headerBottom();
      element!.hidden = !box || box.bottom <= covered || box.top >= window.innerHeight;
      if (!box) return;
      element!.textContent = mark.dataset.previewLabel ?? "";
      element!.style.left = `${Math.max(0, box.left)}px`;
      element!.style.top = `${Math.min(Math.max(box.top, covered), box.bottom - LABEL_HEIGHT)}px`;
      element!.style.maxWidth = `${Math.min(240, box.width * 0.6)}px`;
    }
    place();
    if (!mark) return;
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    for (const child of [document.body, ...mark.children]) resized?.observe(child);
    window.addEventListener("scroll", place, { passive: true });
    window.addEventListener("resize", place);
    return () => {
      resized?.disconnect();
      window.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  });
  return <div ref={label} data-preview-name="" aria-hidden hidden className="pointer-events-none fixed z-[60] truncate rounded-br-md bg-blue-600 px-1.5 text-[11px] font-semibold leading-5 text-white" />;
}

export function StorePreviewFrame() {
  const [store, setStore] = useState<StorePayload | null>(null);
  const [mode, setMode] = useState<PreviewEditMode | null>(null);
  const [pointed, setPointed] = useState<HTMLElement | null>(null);
  const selected = useRef<string | null>(null);
  /** The section clicked here last. The parent selects it next, and the visitor is already looking at it. */
  const clicked = useRef<string | null>(null);
  /** A selected section to scroll to once it is on screen. A new one arrives a moment after it is selected. */
  const waiting = useRef<string | null>(null);
  const editing = mode?.edit ?? false;
  const motion = useRef<StoreMotionHandle>(null);
  const [playing, setPlaying] = useState<{ sectionId: string | null } | null>(null);
  /** Sections that played because they were selected. Each does so once. */
  const played = useRef(new Set<string>());

  useEffect(() => {
    const parent = window.parent;
    if (parent === window) return;
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== parent) return;
      if (isStorePreviewMessage(event.data)) setStore(event.data.store);
      if (isPreviewPlayMessage(event.data)) setPlaying({ sectionId: event.data.sectionId });
      if (!isPreviewModeMessage(event.data)) return;
      const { edit, selectedId } = event.data;
      if (selectedId !== selected.current) {
        waiting.current = selectedId === clicked.current ? null : selectedId;
        selected.current = selectedId;
        clicked.current = null;
      }
      setMode({ edit, selectedId });
    }
    // Store links point at the live store, which refuses to be framed; keep the preview in place.
    function onClick(event: MouseEvent) {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!anchor) return;
      event.preventDefault();
      // The store shows what is behind these itself.
      if (anchor.matches("[data-opens-here]")) return;
      const url = new URL(anchor.getAttribute("href") ?? "", window.location.href);
      if (url.origin === window.location.origin && url.hash) {
        document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView({ behavior: "smooth" });
      } else if (url.protocol === "https:" || url.protocol === "http:") {
        window.open(url.href, "_blank", "noopener,noreferrer");
      }
    }
    window.addEventListener("message", onMessage);
    document.addEventListener("click", onClick, true);
    let waits = true;
    function ready() {
      if (!waits) return;
      waits = false;
      clearTimeout(timer);
      parent.postMessage({ type: STORE_PREVIEW_READY }, window.location.origin);
    }
    // A section that is added or switched to then shows at once, whichever it is. One that is still on its way appears later.
    const timer = setTimeout(ready, READY_WITHIN_MS);
    void loadParts().then(ready);
    return () => {
      waits = false;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  useEffect(() => {
    if (!editing) return;
    const parent = window.parent;
    // On the window and before the page itself, so no link, button or form of the store gets the event.
    function stop(event: Event) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    // A touch that scrolls never becomes a click.
    function onClick(event: MouseEvent) {
      stop(event);
      const mark = markAt(event.target);
      if (!mark) return;
      const target = targetOf(mark);
      clicked.current = target.area === "section" ? target.id : null;
      waiting.current = null;
      parent.postMessage({ type: STORE_PREVIEW_SELECT, target }, window.location.origin);
    }
    // The section list is the way in for the keyboard. Space on the page itself still scrolls.
    function onKey(event: KeyboardEvent) {
      if (event.key === "Enter" || (event.key === " " && event.target !== document.body)) stop(event);
    }
    function onFocus(event: FocusEvent) {
      if (event.target instanceof HTMLElement && event.target.matches(FORM_CONTROL)) event.target.blur();
    }
    function onPoint(event: PointerEvent) {
      if (event.pointerType === "mouse") setPointed(markAt(event.target));
    }
    const onLeave = () => setPointed(null);
    const stopped = ["auxclick", "dblclick", "mousedown", "submit", "dragstart"];
    for (const type of stopped) window.addEventListener(type, stop, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("focusin", onFocus, true);
    window.addEventListener("pointerover", onPoint, true);
    document.documentElement.addEventListener("pointerleave", onLeave);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return () => {
      for (const type of stopped) window.removeEventListener(type, stop, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("focusin", onFocus, true);
      window.removeEventListener("pointerover", onPoint, true);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      setPointed(null);
    };
  }, [editing]);

  useEffect(() => {
    if (store && waiting.current && scrollToSection(waiting.current)) waiting.current = null;
    const id = mode?.edit ? mode.selectedId : null;
    if (!id || played.current.has(id) || (store?.layout?.motion ?? "off") === "off") return;
    const mark = markOf(id);
    if (!mark || !boxOf(mark)) return;
    played.current.add(id);
    motion.current?.play(id);
  }, [mode, store]);

  useEffect(() => {
    if (!playing) return;
    motion.current?.play(playing.sectionId);
    if (playing.sectionId !== null || document.querySelector("[data-arrive]")) return;
    // Nothing on screen can move, as with a plain hero. Then Play would seem to do nothing, so it goes to the first section that arrives.
    const next = document.querySelector("[data-wait]")?.closest<HTMLElement>("[data-preview-section]")?.dataset.previewSection;
    if (next) scrollToSection(next);
  }, [playing]);

  if (!store) return <StoreSkeleton />;
  return (
    <PreviewModeProvider value={mode}>
      <StoreApp preview={store} workspace={store.workspace} motionRef={motion} />
      {editing ? <MarkName pointed={pointed} selectedId={mode?.selectedId ?? null} /> : null}
    </PreviewModeProvider>
  );
}
