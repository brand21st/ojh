"use client";

import { useState, type SyntheticEvent } from "react";
import Image from "next/image";
import { Package } from "lucide-react";
import { cn } from "@/lib/utils";

/** `data-loaded` once the picture is there. A dark store puts white behind it only then (marketplace.module.css). */
function useLoaded(src?: string | null) {
  const [loaded, setLoaded] = useState<string>();
  const check = (img: HTMLImageElement | null) => {
    if (src && img?.complete && img.naturalWidth) setLoaded(src);
  };
  return { check, props: { "data-loaded": src && loaded === src ? "" : undefined, onLoad: (event: SyntheticEvent<HTMLImageElement>) => check(event.currentTarget) } };
}

/** An image from any address, shown as it is. */
export function PlainImage({ src, className, onFail }: { src: string; className?: string; onFail?: () => void }) {
  const { check, props } = useLoaded(src);
  return (
    // eslint-disable-next-line @next/next/no-img-element -- next/image would need every host allow-listed.
    <img
      src={src}
      alt=""
      className={className}
      fetchPriority="high"
      {...props}
      onError={onFail}
      // An image that loaded or failed before React took over sends no event.
      ref={(img) => {
        check(img);
        if (onFail && img?.complete && img.currentSrc && !img.naturalWidth) onFail();
      }}
    />
  );
}

export function StoreImage({
  src,
  alt,
  sizes,
  className,
  preload = false,
  eager = false,
  objectPosition,
  onLoad,
  onFail,
}: {
  src?: string | null;
  alt: string;
  sizes: string;
  className?: string;
  preload?: boolean;
  /** Load it now, even where the browser would wait until it is on screen. */
  eager?: boolean;
  objectPosition?: string;
  onLoad?: () => void;
  onFail?: () => void;
}) {
  const { props } = useLoaded(src);
  if (!src) {
    return (
      <span className="flex size-full items-center justify-center bg-[var(--photo,#f4f4f5)] text-zinc-300" aria-hidden>
        <Package className="size-8" strokeWidth={1.5} />
      </span>
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      fill
      sizes={sizes}
      preload={preload}
      loading={preload ? undefined : eager ? "eager" : "lazy"}
      className={cn("object-cover", className)}
      style={objectPosition ? { objectPosition } : undefined}
      {...props}
      onLoad={(event) => {
        props.onLoad(event);
        onLoad?.();
      }}
      onError={onFail}
    />
  );
}
