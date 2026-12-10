import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { MAX_CATEGORY_TITLE_LENGTH } from '../utils';
import { useI18n } from '../i18n';

export interface UseTextPromptOptions {
  isOpen: boolean;
  initialValue?: string;
  maxLength?: number;
  placeholder?: string;
  helperText?: string;
  onConfirm: (value: string) => void;
  onClose: () => void;
}

export interface UseTextPromptReturn {
  canConfirm: boolean;
  onPrimary: () => void;
  renderField: () => ReactNode;
}

export function useTextPrompt({
  isOpen,
  initialValue = '',
  maxLength = MAX_CATEGORY_TITLE_LENGTH,
  placeholder,
  helperText,
  onConfirm,
  onClose,
}: UseTextPromptOptions): UseTextPromptReturn {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const { t } = useI18n();

  // Reset to the target value each time the dialog (re)opens so the rename
  // pre-fill and a previously-typed value never leak between invocations.
  // Uses React's render-time adjustment pattern (same as Category's fold state)
  // rather than a setState-in-effect, which React's lint rules discourage.
  const [prevOpen, setPrevOpen] = useState(isOpen);
  if (isOpen && !prevOpen) {
    setPrevOpen(true);
    setValue(initialValue);
  } else if (!isOpen && prevOpen) {
    setPrevOpen(false);
  }

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isOpen]);

  const trimmed = value.trim();
  const canConfirm = trimmed.length > 0;

  const handlePrimaryAction = () => {
    if (canConfirm) onConfirm(trimmed);
  };

  const handleEnterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (canConfirm) {
        onConfirm(trimmed);
        onClose();
      }
    }
  };

  const renderField = (): ReactNode => (
    <>
      <div className="modal-text-input-wrap">
        <input
          ref={inputRef}
          className="modal-text-input"
          type="text"
          value={value}
          maxLength={maxLength}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleEnterKey}
          placeholder={placeholder}
        />
        <span className="modal-text-input-counter">
          {value.length}/{maxLength}
        </span>
      </div>
      <p className="modal-text-input-hint">
        {helperText ?? t('prompt.maxCharacters', { count: maxLength })}
      </p>
    </>
  );

  return {
    canConfirm,
    onPrimary: handlePrimaryAction,
    renderField,
  };
}
