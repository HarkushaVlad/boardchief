"use client";

import { useCallback, useEffect, useState } from "react";
import type { UIEvent } from "react";
import { cx } from "@/utils/cx";

/**
 * The soft edge of an internal scroll region: a 24px masked 1px backdrop
 * blur, a 16px masked 4px blur closer to the edge, and a wash of the
 * enclosing surface colour. Each layer fades in over 24px of available
 * scroll, so the resting edge stays crisp when nothing overflows past it.
 *
 *   const fade = useScrollFade();
 *   <div className="relative min-h-0 flex-1">
 *     <div ref={fade.ref} onScroll={fade.onScroll} className="h-full overflow-y-auto">…</div>
 *     <ScrollFade progress={fade.progress} surfaceClassName="from-background-primary-default" />
 *     <ScrollFade edge="bottom" progress={fade.bottomProgress} surfaceClassName="from-background-primary-default" />
 *   </div>
 *
 * Keep the header outside the scroll region, and the overlay outside the
 * scroller (it must stay put while the content moves under it). Opacity goes
 * on each layer, never on the wrapper: a translucent parent becomes the
 * backdrop root, and the blur layers would sample nothing.
 */

/** Scroll distance, in px, over which the fade ramps from 0 to 1. */
export const SCROLL_FADE_DISTANCE = 24;

export function useScrollFade(distance = SCROLL_FADE_DISTANCE) {
  const [progress, setProgress] = useState(0);
  const [bottomProgress, setBottomProgress] = useState(0);
  const [element, setElement] = useState<HTMLElement | null>(null);

  const measure = useCallback(
    (node: HTMLElement) => {
      const top = Math.max(0, node.scrollTop);
      const remaining = Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop);
      setProgress(Math.min(1, top / distance));
      setBottomProgress(Math.min(1, remaining / distance));
    },
    [distance],
  );

  const ref = useCallback(
    (node: HTMLElement | null) => {
      setElement(node);
      if (node) measure(node);
    },
    [measure],
  );

  useEffect(() => {
    if (!element) return;
    const update = () => measure(element);
    update();
    const resize = new ResizeObserver(update);
    resize.observe(element);
    const mutation = new MutationObserver(update);
    mutation.observe(element, { childList: true, subtree: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [element, measure]);

  const onScroll = useCallback(
    (event: UIEvent<HTMLElement>) => measure(event.currentTarget),
    [measure],
  );
  const reset = useCallback(() => {
    setProgress(0);
    setBottomProgress(0);
  }, []);
  return { progress, bottomProgress, onScroll, ref, reset };
}

export interface ScrollFadeProps {
  /** 0 at rest, 1 once the region has scrolled `SCROLL_FADE_DISTANCE`. */
  progress: number;
  /** Which vertical edge of the scroll region to soften. Defaults to "top". */
  edge?: "top" | "bottom";
  /**
   * The `from-*` class of the surface the region sits on, written out in
   * full so Tailwind can see it. Defaults to the primary surface.
   */
  surfaceClassName?: string;
  className?: string;
}

export function ScrollFade({ progress, edge = "top", surfaceClassName = "from-background-primary-default", className }: ScrollFadeProps) {
  const isBottom = edge === "bottom";
  return (
    <div aria-hidden className={cx("pointer-events-none absolute inset-x-0 z-10 h-6", isBottom ? "bottom-0" : "top-0", className)}>
      <div
        className={cx(
          "absolute inset-0 backdrop-blur-[1px]",
          isBottom ? "[mask-image:linear-gradient(to_top,black,transparent)]" : "[mask-image:linear-gradient(to_bottom,black,transparent)]",
        )}
        style={{ opacity: progress }}
      />
      <div
        className={cx(
          "absolute inset-x-0 h-4 backdrop-blur-[4px]",
          isBottom ? "bottom-0 [mask-image:linear-gradient(to_top,black,transparent)]" : "top-0 [mask-image:linear-gradient(to_bottom,black,transparent)]",
        )}
        style={{ opacity: progress }}
      />
      <div
        className={cx("absolute inset-0 to-transparent", isBottom ? "bg-linear-to-t" : "bg-linear-to-b", surfaceClassName)}
        style={{ opacity: progress }}
      />
    </div>
  );
}
