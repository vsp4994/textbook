import type { KeyboardShortcutDefinition } from './types';

export const KEYBOARD_SHORTCUTS: KeyboardShortcutDefinition[] = [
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
