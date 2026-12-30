import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n';
import { LedgerEntryActions } from './LedgerEntryActions';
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
                <LedgerEntryActions onEdit={() => onEdit(row.entry)} onDelete={() => onDelete(row.entry)} />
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

const LedgerEntryRow = ({ row, currency, onEdit }: {
  row: LedgerEntryRow;
  currency: string;
  onEdit: LedgerEntriesProps['onEdit'];
}) => {
  const { t, locale } = useI18n();
  const title = formatMobileEntryTitle(row.entry, currency, locale);

  return (
    <li className="ledger-entry-block todo-item has-description">
      <button id={`ledger-entry-${row.entry.id}`} type="button" className="todo-row ledger-entry-button"
        aria-label={`${t('ledger.editEntry')}: ${row.transaction}, ${title.amount}, ${title.date}${row.entry.description ? `, ${row.entry.description}` : ''}`}
        onClick={() => onEdit(row.entry)}>
        <span className={`ledger-entry-flow${row.entry.type === 'money_given' ? ' ledger-entry-outflow' : ''}`}
          role="img" aria-label={row.transaction} title={row.transaction}>
          <Icon name={FLOW_ICONS[row.entry.type]} />
        </span>
        <span className="todo-task-content ledger-entry-content">
          <span className="todo-task-content__title-ledger">
            <span className={row.entry.type === 'money_given' ? 'ledger-entry-outflow' : undefined}>
              {title.amount} •{' '}
            </span>
            <span className="todo-task-content__description-ledger">{title.date}</span>
          </span>
          {row.entry.description?.trim() && (
            <span className="todo-task-content__description-ledger">{row.entry.description}</span>
          )}
        </span>
      </button>
    </li>
  );
};

export const LedgerEntryBlocks = ({ rows, currency, onEdit }: Omit<LedgerEntriesProps, 'onDelete'> & { currency: string }) => {
  const { t } = useI18n();
  return (
    <ol className="ledger-entry-list" aria-label={t('ledger.transactions')}>
      {rows.map((row) => (
        <LedgerEntryRow key={row.entry.id} row={row} currency={currency} onEdit={onEdit} />
      ))}
    </ol>
  );
};
