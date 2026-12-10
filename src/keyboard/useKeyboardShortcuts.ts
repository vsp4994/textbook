import { useEffect, useRef } from 'react';
import { KEYBOARD_SHORTCUTS } from './keyboardShortcuts';
import type { KeyboardShortcutCombo } from './types';

export type ShortcutHandlers = Record<string, () => void>;

const isEditableElement = (element: Element | null): boolean =>
  element instanceof HTMLElement &&
  (element.isContentEditable ||
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.tagName === 'SELECT');

const matchesCombo = (event: KeyboardEvent, combo: KeyboardShortcutCombo): boolean =>
  event.key === combo.key &&
  Boolean(combo.altKey) === event.altKey &&
  Boolean(combo.ctrlKey) === event.ctrlKey &&
  Boolean(combo.metaKey) === event.metaKey &&
  Boolean(combo.shiftKey) === event.shiftKey;

export interface UseKeyboardShortcutsOptions {
  handlers: ShortcutHandlers;
  enabled?: boolean;
  ignoreEditableTargets?: boolean;
}

export const useKeyboardShortcuts = ({
  handlers,
  enabled = true,
  ignoreEditableTargets = true,
}: UseKeyboardShortcutsOptions) => {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (ignoreEditableTargets && isEditableElement(document.activeElement)) return;

      const shortcut = KEYBOARD_SHORTCUTS.find(({ combo }) => matchesCombo(event, combo));
      if (!shortcut) return;
      const handler = handlersRef.current[shortcut.action];
      if (!handler) return;

      // Swallow the key so the browser never also acts on it (e.g. macOS
      // Safari maps ⌥⌘←/→ to back/forward history navigation).
      event.preventDefault();
      handler();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, ignoreEditableTargets]);
};
