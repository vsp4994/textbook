
export interface KeyboardShortcutCombo {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

export interface KeyboardShortcutDefinition {
  action: string;
  combo: KeyboardShortcutCombo;
}
