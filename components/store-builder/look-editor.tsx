"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { LookPhoto, lookPointClass, lookPointStyle } from "@/components/storefront/premium-product-sections";
import { PREMIUM_ROW_LIMITS, SECTION_TEXT_LIMITS as LIMIT, type LayoutSection } from "@/modules/storefront/layout/schema";
import { TextField } from "./parts";
import { DescribedPhoto, Missing, type PremiumFormProps } from "./premium-section-editors";
import { OneProductPicker, useProductSummaries } from "./product-picker";
import { editRow, rowKey } from "./row-identity";
import { RowList } from "./row-list";

type Point = LayoutSection<"shop_look">["settings"]["points"][number];
type Spot = { x: number; y: number };

const MAX = PREMIUM_ROW_LIMITS.lookPoints;
/** Where new points go without a tap: the first of these that is free. */
const SPOTS: Spot[] = [{ x: 50, y: 50 }, { x: 25, y: 30 }, { x: 75, y: 30 }, { x: 25, y: 70 }, { x: 75, y: 70 }];
const NEAR = 10;
/** How far a finger or mouse goes before it is a drag. */
const DRAG_PX = 4;
/** lookPointStyle() draws a point at least this far from the edges, however close to them it is stored. */
const EDGE_PX = 22;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const percent = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
/** One arrow press. Away from an edge it starts where the point is drawn, so the first press already shows. */
function nudge(value: number, by: number, size: number) {
  const edge = size ? Math.min(50, (EDGE_PX / size) * 100) : 0;
  return percent((by > 0 ? Math.max(value, edge) : by < 0 ? Math.min(value, 100 - edge) : value) + by);
}
const freeSpot = (points: Point[]) => SPOTS.find((spot) => !points.some((point) => Math.hypot(point.x - spot.x, point.y - spot.y) < NEAR)) ?? SPOTS[0];
const newPoint = ({ x, y }: Spot): Point => ({ id: `point-${Math.random().toString(36).slice(2, 10)}`, x, y, productId: null });

export function ShopLookForm({ id, uploadKey, settings, change, onUploadImage }: PremiumFormProps<"shop_look">) {
  const { title, imageUrl, imageAlt, points } = settings;
  const photo = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** The point on its way. It is saved where it is let go. */
  const [dragged, setDragged] = useState<({ key: string } & Spot) | null>(null);
  const grab = useRef<{ key: string; point: Spot; fromX: number; fromY: number; moved: boolean } | null>(null);
  const focusNext = useRef("");
  useEffect(() => {
    if (focusNext.current) document.getElementById(focusNext.current)?.focus({ preventScroll: true });
    focusNext.current = "";
  }, [points]);
  const { data: known } = useProductSummaries([...new Set(points.flatMap(({ productId }) => productId ?? []))]);

  const setPoints = (edit: (points: Point[]) => Point[]) => change((now) => ({ points: edit(now.points) }));
  const editPoint = (key: string, patch: Partial<Point>) => setPoints((current) => editRow(current, key, patch));
  /** A disabled fieldset stops buttons, but not taps on the photo. */
  const locked = () => Boolean(photo.current?.closest("fieldset[disabled]"));
  function spotAt(clientX: number, clientY: number): Spot | null {
    const { left, top, width, height } = photo.current!.getBoundingClientRect();
    return width && height ? { x: percent(((clientX - left) / width) * 100), y: percent(((clientY - top) / height) * 100) } : null;
  }

  /** Where the held point goes: its stored place plus how far the pointer moved, so an axis it doesn't move along stays exact. */
  function heldSpot({ point, fromX, fromY }: NonNullable<typeof grab.current>, event: PointerEvent): Spot | null {
    const { width, height } = photo.current!.getBoundingClientRect();
    return width && height ? { x: percent(point.x + ((event.clientX - fromX) / width) * 100), y: percent(point.y + ((event.clientY - fromY) / height) * 100) } : null;
  }

  function onTap(event: MouseEvent) {
    const spot = spotAt(event.clientX, event.clientY);
    if (locked() || points.length >= MAX || !spot) return;
    const point = newPoint(spot);
    focusNext.current = `${id}-point${points.length}`;
    setSelected(rowKey(point));
    setPoints((current) => (current.length < MAX ? [...current, point] : current));
  }
  function letGo() {
    grab.current = null;
    setDragged(null);
  }
  const drag = (key: string, point: Point) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (event.button || !event.isPrimary || locked()) return;
      const button = event.currentTarget;
      button.setPointerCapture?.(event.pointerId);
      // Safari does not focus a button that is pressed, and the arrow keys need it.
      button.focus({ preventScroll: true });
      grab.current = { key, point, fromX: event.clientX, fromY: event.clientY, moved: false };
    },
    onPointerMove(event: PointerEvent) {
      const from = grab.current;
      if (!from || !event.isPrimary || (!from.moved && Math.hypot(event.clientX - from.fromX, event.clientY - from.fromY) < DRAG_PX)) return;
      const spot = heldSpot(from, event);
      if (!spot) return;
      from.moved = true;
      setDragged({ key: from.key, ...spot });
    },
    onPointerUp(event: PointerEvent) {
      const from = grab.current;
      if (!from || !event.isPrimary) return;
      const spot = from.moved && heldSpot(from, event);
      if (spot) editPoint(from.key, spot);
      letGo();
    },
    // The browser took over, for example to scroll. After a normal end there is nothing left to let go.
    onPointerCancel: letGo,
    onLostPointerCapture: letGo,
  });
  const onKey = (point: Point, index: number) => (event: KeyboardEvent) => {
    if (locked()) return;
    const key = rowKey(point);
    const arrow = ARROWS[event.key];
    if (arrow) {
      event.preventDefault();
      const by = event.shiftKey ? 5 : 1;
      const { width, height } = photo.current!.getBoundingClientRect();
      setPoints((current) => current.map((one) => (rowKey(one) === key ? editRow([one], key, { x: nudge(one.x, arrow[0] * by, width), y: nudge(one.y, arrow[1] * by, height) })[0] : one)));
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      focusNext.current = points.length > 1 ? `${id}-point${Math.min(index, points.length - 2)}` : `${id}-points-add`;
      setPoints((current) => current.filter((one) => rowKey(one) !== key));
    }
  };

  const chosen = points.some((point) => point.productId);
  return (
    <>
      <TextField id={`${id}-title`} label="Heading" value={title} max={LIMIT.heading} hint="Leave empty to hide the heading." onChange={(value) => change(() => ({ title: value }))} />
      <DescribedPhoto id={id} uploadKey={uploadKey} hint={points.length ? "If you change the photo, check that your points are still in the right place." : "One photo with a few of your products in it."} url={imageUrl} alt={imageAlt} onUploadImage={onUploadImage} onUrl={(url) => change(() => ({ imageUrl: url }))} onAlt={(value) => change(() => ({ imageAlt: value }))} />
      {imageUrl ? (
        <>
          <div>
            {/* The dashboard has another colour under this name. */}
            <div ref={photo} className="select-none" style={{ "--accent": "#18181b" } as CSSProperties}>
              <LookPhoto photo={{ url: imageUrl, alt: imageAlt }} sizes="(max-width: 1023px) 100vw, 400px">
                {/* "Add point" does the same for the keyboard. */}
                <div data-photo-area aria-hidden className="absolute inset-0 cursor-crosshair" onClick={onTap} />
                {points.map((point, index) => {
                  const key = rowKey(point);
                  const name = known?.find((product) => product.id === point.productId)?.name;
                  return (
                    <button key={key} id={`${id}-point${index}`} type="button" className={`${lookPointClass} cursor-grab touch-none active:cursor-grabbing`} style={{ ...lookPointStyle(dragged?.key === key ? dragged : point), zIndex: key === selected ? 1 : undefined }}
                      aria-label={`Point ${index + 1}, ${name ?? (point.productId ? "product chosen" : "choose a product")}`} aria-pressed={key === selected} aria-describedby={`${id}-how`} onFocus={() => setSelected(key)} onKeyDown={onKey(point, index)} {...drag(key, point)}>
                      <span aria-hidden className="absolute right-0 top-0 grid size-4 place-items-center rounded-full bg-zinc-900 text-[10px] font-semibold leading-none text-white ring-1 ring-white">{index + 1}</span>
                    </button>
                  );
                })}
              </LookPhoto>
            </div>
            <p id={`${id}-how`} className="mt-1 text-xs text-muted">Tap a product in the photo to add a point. Drag a point to move it, or use the arrow keys. The Delete key removes it.</p>
          </div>
          <RowList id={`${id}-points`} title="Your points" noun="point" rows={points} max={MAX} blank={() => newPoint(freeSpot(points))} highlighted={selected} onRowFocus={(point) => setSelected(rowKey(point))} onRows={setPoints}>
            {(point, index) => {
              const key = rowKey(point);
              return (
                <OneProductPicker id={`${id}-points-${index}`} label={`Point ${index + 1} product`} productId={point.productId} known={known} onChange={(productId) => editPoint(key, { productId })}
                  goneNote="This product is not in your store now, so shoppers don’t see this point." />
              );
            }}
          </RowList>
          {chosen ? null : <Missing>{points.length ? "Choose a product for a point to show this section." : "Add a point and choose its product to show this section."}</Missing>}
        </>
      ) : <Missing>{points.length ? "Add a photo to show this section. Your points are kept." : "Add a photo to show this section, then tap each product in it."}</Missing>}
    </>
  );
}
