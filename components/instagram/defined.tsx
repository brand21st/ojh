"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

const WIDTH = 272;
const EDGE = 16;
const GAP = 6;
/** Long enough to move the mouse from the name to the text. */
const LEAVE_MS = 120;

type Place = { left: number; width: number; top?: number; bottom?: number };

/** Below the name, or above it near the end of the screen, and always inside the screen. */
function placeFor(name: HTMLElement): Place {
  const { clientWidth, clientHeight } = document.documentElement;
  const box = name.getBoundingClientRect();
  const width = Math.min(WIDTH, clientWidth - 2 * EDGE);
  const left = Math.max(EDGE, Math.min(box.left, clientWidth - width - EDGE));
  return clientHeight - box.bottom < 140 && box.top > 140 ? { left, width, bottom: clientHeight - box.top + GAP } : { left, width, top: box.bottom + GAP };
}

/** The name of a figure. Hover, tap or keyboard focus shows what it means. */
export function Defined({ label, meaning, className }: { label: string; meaning: string; className?: string }) {
  const id = useId();
  const name = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** A second tap closes it. The first one may have opened it by its focus already. */
  const openAtPress = useRef(false);
  const open = place !== null;

  const show = () => {
    clearTimeout(leaving.current);
    if (name.current) setPlace(placeFor(name.current));
  };
  const hide = () => {
    clearTimeout(leaving.current);
    setPlace(null);
  };
  const hideSoon = () => {
    leaving.current = setTimeout(() => setPlace(null), LEAVE_MS);
  };
  useEffect(() => () => clearTimeout(leaving.current), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => (event.key === "Escape" ? setPlace(null) : null);
    // Safari gives a button that was tapped no focus, so there is no blur either.
    const onPress = (event: PointerEvent) => (name.current?.contains(event.target as Node) ? null : setPlace(null));
    const onMove = () => (name.current ? setPlace(placeFor(name.current)) : null);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open]);

  return (
    <>
      <button
        ref={name}
        type="button"
        aria-describedby={open ? id : undefined}
        onPointerEnter={(event) => (event.pointerType === "mouse" ? show() : null)}
        onPointerLeave={(event) => (event.pointerType === "mouse" ? hideSoon() : null)}
        onPointerDown={(event) => (openAtPress.current = open && event.pointerType !== "mouse")}
        onFocus={show}
        onBlur={hide}
        onClick={() => {
          if (openAtPress.current) hide();
          else show();
          openAtPress.current = false;
        }}
        className={cn(
          "relative inline-flex cursor-help items-center gap-1 rounded text-left after:absolute after:-inset-x-1 after:-inset-y-2.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
          className
        )}
      >
        {label}
        <Info aria-hidden className="size-3 shrink-0 opacity-70" />
      </button>
      {place
        ? createPortal(
            <span
              id={id}
              role="tooltip"
              style={place}
              onPointerEnter={() => clearTimeout(leaving.current)}
              onPointerLeave={hideSoon}
              className="fixed z-50 rounded-xl border border-border bg-card p-3 text-left text-xs font-normal leading-5 text-foreground shadow-lg"
            >
              {meaning}
            </span>,
            document.body
          )
        : null}
    </>
  );
}
