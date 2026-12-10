import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

const FLIP_MARGIN = 8;

// Vertical gap between the trigger and its menu. Must match the CSS
// `.dropdown-menu` `top/bottom: calc(100% + 4px)` offsets.
const MENU_GAP = 4;

export const useDropdownFlip = (
  isOpen: boolean
): { ref: RefObject<HTMLDivElement | null>; flip: boolean } => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [flip, setFlip] = useState(false);

  useLayoutEffect(() => {
    if (!isOpen) {
      return;
    }

    const measure = () => {
      const wrapper = ref.current;
      const menu = wrapper?.querySelector<HTMLElement>('.dropdown-menu');
      if (!wrapper || !menu) return;
      // Measure the trigger position and the menu height independently rather
      // than the menu's current rect: reading our own flip state back would
      // make the flag oscillate while hovering right at the edge.
      const wrapperRect = wrapper.getBoundingClientRect();
      const menuHeight = menu.offsetHeight;
      const spillsBelow =
        wrapperRect.bottom + MENU_GAP + menuHeight > window.innerHeight - FLIP_MARGIN;
      setFlip(spillsBelow);
    };

    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [isOpen]);

  return { ref, flip };
};
