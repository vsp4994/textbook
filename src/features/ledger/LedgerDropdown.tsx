import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { ledgerNameKey } from './ledgerModel';
import { LEDGER_NAME_MAX_LENGTH } from './ledgerFormConstants';

interface LedgerDropdownProps {
  label: string;
  value: string;
  isDisabled: boolean;
  className?: string;
  onClose?: () => void;
  children: ReactNode;
}

export const LedgerDropdown = ({ label, value, isDisabled, className, onClose, children }: LedgerDropdownProps) => {
  const dropdown = useRef<HTMLDetailsElement>(null);

  const close = () => {
    if (!dropdown.current) return;
    dropdown.current.open = false;
    dropdown.current.querySelector('summary')?.focus();
  };

  useEffect(() => {
    const handleOutsidePointer = (event: PointerEvent) => {
      const element = dropdown.current;
      if (element?.open && event.target instanceof Node && !element.contains(event.target)) element.open = false;
    };
    document.addEventListener('pointerdown', handleOutsidePointer);
    return () => document.removeEventListener('pointerdown', handleOutsidePointer);
  }, []);

  return (
    <details
      ref={dropdown}
      className={`ledger-dropdown${className ? ` ${className}` : ''}`}
      onToggle={(event) => {
        if (event.currentTarget.open) event.currentTarget.querySelector('input')?.focus();
        else onClose?.();
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onClick={(event) => {
        if (!event.defaultPrevented && event.target instanceof Element && event.target.closest('button')) close();
      }}
      onKeyDown={(event) => {
        if (!event.currentTarget.open) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.move-destination:not(:disabled)')];
        const current = options.findIndex((option) => option === event.target);
        const next = event.key === 'ArrowDown' ? options[current + 1] : options[current - 1];
        if (next) {
          event.preventDefault();
          next.focus();
        }
      }}
    >
      <summary aria-disabled={isDisabled || undefined} tabIndex={isDisabled ? -1 : undefined}
        onClick={(event) => { if (isDisabled) event.preventDefault(); }}>
        <span className="ledger-field-label">{label}</span>
        <span className="ledger-field-control ledger-dropdown__value">{value}</span>
      </summary>
      <div className="ledger-dropdown__panel">{children}</div>
    </details>
  );
};

interface LedgerNamePickerProps {
  label: string;
  names: ReadonlyMap<string, string>;
  value: string;
  isOptional?: boolean;
  isDisabled: boolean;
  onChange: (value: string) => void;
}

export const LedgerNamePicker = ({ label, names, value, isOptional, isDisabled, onChange }: LedgerNamePickerProps) => {
  const { t } = useI18n();
  const search = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const searchKey = ledgerNameKey(query);
  const selectedKey = ledgerNameKey(value);
  const options = new Map(names);
  if (selectedKey && !options.has(selectedKey)) options.set(selectedKey, value);
  const matches = [...options].filter(([key]) => key.includes(searchKey));
  const isNewNameTooLong = !options.has(searchKey) && query.trim().length > LEDGER_NAME_MAX_LENGTH;

  const reset = () => {
    setQuery('');
    setIsAdding(false);
  };

  return (
    <LedgerDropdown label={label} value={value || t('ledger.noValue')} isDisabled={isDisabled} onClose={reset}>
      <input ref={search} type="search" className="ledger-field-control" value={query}
        maxLength={isAdding ? LEDGER_NAME_MAX_LENGTH : undefined}
        aria-invalid={isNewNameTooLong || undefined}
        aria-label={t('ledger.searchValues', { field: label })}
        placeholder={t(isAdding ? 'ledger.newValue' : 'ledger.searchValues', { field: label })}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (options.has(searchKey) || isAdding) addButton.current?.click();
        }} />
      {isNewNameTooLong && <p role="alert">{t('ledger.nameTooLong', { limit: LEDGER_NAME_MAX_LENGTH })}</p>}
      <ul className="move-destination-list ledger-dropdown__options" aria-label={label}>
        {isOptional && !searchKey && (
          <li><button type="button" className="move-destination" aria-current={!value || undefined}
            onClick={() => onChange('')}>{t('ledger.noValue')}</button></li>
        )}
        {matches.map(([key, name]) => (
          <li key={key}>
            <button type="button" className={`move-destination${key === selectedKey ? ' is-selected' : ''}`}
              aria-current={key === selectedKey || undefined} onClick={() => onChange(name)}>{name}</button>
          </li>
        ))}
        <li><button ref={addButton} type="button" className="move-destination ledger-dropdown__add"
          disabled={isNewNameTooLong}
          onClick={(event) => {
            if (searchKey) {
              onChange(options.get(searchKey) ?? query.trim());
              return;
            }
            event.preventDefault();
            setIsAdding(true);
            search.current?.focus();
          }}>+ {t('ledger.addValue')}</button></li>
      </ul>
    </LedgerDropdown>
  );
};
