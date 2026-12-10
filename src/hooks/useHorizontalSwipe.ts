import { useEffect, useRef } from 'react';

interface HorizontalSwipeOptions {
  onSwipeLeft: () => void;
  onSwipeRight: () => void;
  threshold?: number;
  shouldIgnoreTarget?: (target: EventTarget | null) => boolean;
  enabled?: boolean;
}

export const useHorizontalSwipe = ({
  onSwipeLeft,
  onSwipeRight,
  threshold = 60,
  shouldIgnoreTarget = () => false,
  enabled = true,
}: HorizontalSwipeOptions) => {
  const elementRef = useRef<HTMLElement | null>(null);

  // Keep the latest callbacks in refs, refreshed after every render, so the
  // listeners (attached once per `enabled` state) always invoke fresh values.
  const onSwipeLeftRef = useRef(onSwipeLeft);
  const onSwipeRightRef = useRef(onSwipeRight);
  const shouldIgnoreTargetRef = useRef(shouldIgnoreTarget);
  useEffect(() => {
    onSwipeLeftRef.current = onSwipeLeft;
    onSwipeRightRef.current = onSwipeRight;
    shouldIgnoreTargetRef.current = shouldIgnoreTarget;
  });

  useEffect(() => {
    const element = elementRef.current;
    if (!element || !enabled) return;

    let startX = 0;
    let startY = 0;
    let activePointerId: number | null = null;

    const onPointerDown = (event: PointerEvent) => {
      if (activePointerId !== null) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (shouldIgnoreTargetRef.current(event.target)) return;

      activePointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
    };

    // Listen for the release on `window` so a fast swipe that lifts off
    // outside the element still registers.
    const finishGesture = (event: PointerEvent) => {
      if (event.pointerId !== activePointerId) return;
      activePointerId = null;

      const dx = event.clientX - startX;
      const dy = event.clientY - startY;

      if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.5) return;

      if (dx < 0) onSwipeLeftRef.current();
      else onSwipeRightRef.current();
    };

    // The browser took over (native scroll, inner horizontal scroll, …) — drop
    // any pending swipe so navigation is never triggered accidentally.
    const cancelGesture = (event: PointerEvent) => {
      if (event.pointerId === activePointerId) activePointerId = null;
    };

    element.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', finishGesture);
    window.addEventListener('pointercancel', cancelGesture);
    return () => {
      element.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', finishGesture);
      window.removeEventListener('pointercancel', cancelGesture);
    };
  }, [enabled, threshold]);

  return elementRef;
};
