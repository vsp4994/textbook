import type { KeyboardShortcutDefinition } from './types';

export const KEYBOARD_SHORTCUTS: KeyboardShortcutDefinition[] = [
  {
    action: 'search.openMac',
    combo: { metaKey: true, key: 'o' },
  },
  {
    action: 'search.openWindows',
    combo: { ctrlKey: true, key: 'o' },
  },
  {
    action: 'navigation.openStarred',
    combo: { metaKey: true, ctrlKey: true, key: 's' },
  },
  {
    action: 'navigation.nextList',
    combo: { metaKey: true, ctrlKey: true, key: 'ArrowRight' },
  },
  {
    action: 'navigation.previousList',
    combo: {
      metaKey: true, ctrlKey: true, key: 'ArrowLeft'
    },
  },
];
