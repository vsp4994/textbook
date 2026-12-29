import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n';
import { formatLedgerAmount, type LedgerEntry } from './ledgerModel';

const ENTRY_FIELDS = [
  { field: 'date', label: 'ledger.date', icon: 'ri-calendar-line' },
  { field: 'transaction', label: 'ledger.transaction', icon: 'ri-exchange-line' },
  { field: 'description', label: 'ledger.description', icon: 'ri-file-text-line' },
  { field: 'amount', label: 'ledger.amount', icon: 'ri-coins-line' },
  { field: 'remaining', label: 'ledger.remaining', icon: 'ri-wallet-3-line' },
] as const;

interface LedgerEntryRow {
  entry: LedgerEntry;
  date: string;
  transaction: string;
  description: string;
  amount: string;
  remaining: string;
  amountClassName: string;
}

interface LedgerEntriesProps {
  rows: readonly LedgerEntryRow[];
  onEdit: (entry: LedgerEntry) => void;
  onDelete: (entry: LedgerEntry) => void;
}

export const LedgerEntryTable = ({ rows, onEdit, onDelete }: LedgerEntriesProps) => {
  const { t } = useI18n();
  return (
    <div className="ledger-table-scroll" role="region" aria-label={t('ledger.transactions')} tabIndex={0}>
      <table className="ledger-table" aria-label={t('ledger.transactions')}>
        <thead>
          <tr>
            {ENTRY_FIELDS.map(({ field, label }) => <th key={field} scope="col">{t(label)}</th>)}
            <th scope="col">{t('ledger.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.entry.id} id={`ledger-entry-${row.entry.id}`} tabIndex={-1}>
              {ENTRY_FIELDS.map(({ field }) => (
                <td key={field} className={field === 'amount' ? row.amountClassName : undefined}>{row[field]}</td>
              ))}
              <td>
                <div className="ledger-entry-actions">
                  <button type="button" className="btn btn-outline"
                    aria-label={t('ledger.editEntry')} title={t('ledger.editEntry')} onClick={() => onEdit(row.entry)}>
                    <Icon name="ri-pencil-line" />
                  </button>
                  <button type="button" className="btn btn-outline ledger-delete-action"
                    aria-label={t('ledger.deleteEntry')} title={t('ledger.deleteEntry')} onClick={() => onDelete(row.entry)}>
                    <Icon name="ri-delete-bin-line" />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const FLOW_ICONS = {
  opening_balance: 'ri-wallet-2-line',
  money_given: 'ri-arrow-up-circle-line',
  money_received: 'ri-arrow-down-circle-line',
} as const;

const formatMobileEntryTitle = (entry: LedgerEntry, currency: string, locale: string): { date: string; amount: string } => {
  const [year, month, day] = entry.date.split('-');
  const symbol = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'symbol' })
    .formatToParts(0).find((part) => part.type === 'currency')?.value ?? currency;
  const amount = formatLedgerAmount(entry.amountMinor, currency, locale, 'symbol').replace(symbol, '').trim();
  return { date: `${day}/${month}/${year.slice(-2)}`, amount: `${amount} ${symbol}` };
};

const LedgerEntryRow = ({ row, currency, onEdit, onDelete }: {
  row: LedgerEntryRow;
  currency: string;
  onEdit: LedgerEntriesProps['onEdit'];
  onDelete: LedgerEntriesProps['onDelete'];
}) => {
  const { t, locale } = useI18n();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [shouldFlipMenu, setShouldFlipMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const title = formatMobileEntryTitle(row.entry, currency, locale);

  useLayoutEffect(() => {
    if (!isMenuOpen) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    const menuHeight = menuRef.current?.querySelector<HTMLElement>('.dropdown-menu')?.offsetHeight ?? 0;
    setShouldFlipMenu(Boolean(rect && window.innerHeight - rect.bottom < menuHeight && rect.top > menuHeight));
  }, [isMenuOpen]);

  useEffect(() => {
    if (!isMenuOpen) return;
    const handleOutside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setIsMenuOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setIsMenuOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('focusin', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('focusin', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isMenuOpen]);

  return (
    <li id={`ledger-entry-${row.entry.id}`} tabIndex={-1} className="ledger-entry-block todo-item has-description">
      <div className="todo-row">
        <span className={`ledger-entry-flow${row.entry.type === 'money_given' ? ' ledger-entry-outflow' : ''}`}
          role="img" aria-label={row.transaction} title={row.transaction}>
          <Icon name={FLOW_ICONS[row.entry.type]} />
        </span>
        <div className="todo-task-content ledger-entry-content">
          <span className="todo-task-content__title-ledger">
            <span className={row.entry.type === 'money_given' ? 'ledger-entry-outflow' : undefined}>
              {title.amount} •{' '}
            </span>
            {/* {title.date} */}
            <span className="todo-task-content__description-ledger">{title.date}</span>
          </span>
          {row.entry.description?.trim() && (
            <span className="todo-task-content__description-ledger">{row.entry.description}</span>
          )}
        </div>
        <div ref={menuRef} className={`dropdown todo-menu${isMenuOpen ? ' open' : ''}${shouldFlipMenu ? ' flip-up' : ''}`}>
          <button ref={triggerRef} type="button" className="icon-btn secondary-ledger"
            aria-label={t('task.moreActions')} title={t('task.moreActions')}
            aria-expanded={isMenuOpen} aria-controls={menuId}
            onClick={() => setIsMenuOpen(!isMenuOpen)}>
            <Icon name="ri-more-2-fill" />
          </button>
          {isMenuOpen && (
            <div id={menuId} className="dropdown-menu todo-menu__dropdown">
              <button type="button" className="ledger-entry-block__edit" onClick={() => {
                setIsMenuOpen(false);
                onEdit(row.entry);
              }}>
                <Icon name="ri-pencil-line" /> {t('ledger.editEntry')}
              </button>
              <button type="button" className="delete-action ledger-entry-block__delete" onClick={() => {
                setIsMenuOpen(false);
                onDelete(row.entry);
              }}>
                <Icon name="ri-delete-bin-line" /> {t('ledger.deleteEntry')}
              </button>
            </div>
          )}
        </div>
      </div>
    </li>
  );
};

export const LedgerEntryBlocks = ({ rows, currency, onEdit, onDelete }: LedgerEntriesProps & { currency: string }) => {
  const { t } = useI18n();
  return (
    <ol className="ledger-entry-list" aria-label={t('ledger.transactions')}>
      {rows.map((row) => (
        <LedgerEntryRow key={row.entry.id} row={row} currency={currency} onEdit={onEdit} onDelete={onDelete} />
      ))}
    </ol>
  );
};
