import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { LedgerDropdown, LedgerNamePicker } from './LedgerDropdown';
import { entryTypeLabel } from './ledgerLabels';
import { LEDGER_NAME_MAX_LENGTH } from './ledgerFormConstants';
import {
  DEFAULT_LEDGER_TRACKED_FOR,
  editableLedgerAmount,
  getLedgerNames,
  isNewLedgerEntryType,
  LEDGER_ACCOUNT_CURRENCIES,
  LedgerError,
  localLedgerDate,
  parseLedgerAmount,
  type LedgerAccount,
  type LedgerAccountInput,
  type LedgerEntry,
  type LedgerEntryFields,
  type LedgerEntryInput,
} from './ledgerModel';

const useLedgerSubmission = (onSavingChange?: (isSaving: boolean) => void) => {
  const { t } = useI18n();
  const busy = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>, save: () => Promise<void>) => {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setIsSaving(true);
    onSavingChange?.(true);
    setError(null);
    try {
      await save();
    } catch (failure: unknown) {
      setError(failure instanceof LedgerError ? failure.message : t('ledger.saveError'));
    } finally {
      busy.current = false;
      setIsSaving(false);
      onSavingChange?.(false);
    }
  };
  return { isSaving, error, submit };
};

interface AccountModalProps {
  accounts: readonly LedgerAccount[];
  account?: LedgerAccount;
  hasEntries?: boolean;
  onClose: () => void;
  onSave: (input: LedgerAccountInput) => Promise<string>;
  onSaved: (accountId: string) => void;
}

export const AccountModal = ({ accounts, account, hasEntries, onClose, onSave, onSaved }: AccountModalProps) => {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const formId = useId();
  const currencyHintId = useId();
  const openingHintId = useId();
  const [counterparty, setCounterparty] = useState(account?.counterparty ?? '');
  const [trackedFor, setTrackedFor] = useState(account?.trackedFor ?? DEFAULT_LEDGER_TRACKED_FOR);
  const [openingBalance, setOpeningBalance] = useState('');
  const { isSaving, error, submit } = useLedgerSubmission();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    const fields = new FormData(event.currentTarget);
    void submit(event, async () => {
      const name = String(fields.get('name') ?? '');
      if (name.trim().length > LEDGER_NAME_MAX_LENGTH && name !== account?.name) {
        throw new LedgerError(t('ledger.nameTooLong', { limit: LEDGER_NAME_MAX_LENGTH }));
      }
      const accountId = await onSave({
        name,
        currency: String(fields.get('currency') ?? account?.currency ?? ''),
        counterparty,
        trackedFor,
        openingBalance,
        openingDate: String(fields.get('openingDate') ?? ''),
      });
      onSaved(accountId);
    });
  };

  return (
    <dialog
      ref={dialog}
      className="sync-reconnect-dialog ledger-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!isSaving) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !isSaving) onClose();
      }}
    >
      <div className="modal-content">
        <h3 id={titleId}>{t(account ? 'ledger.editAccount' : 'ledger.createAccount')}</h3>
        <form id={formId} onSubmit={handleSubmit}>
          <fieldset className="ledger-fields ledger-fields--account" disabled={isSaving}>
            <label className="ledger-field--wide">
              {t('ledger.accountName')}
              <input className="ledger-field-control" name="name" defaultValue={account?.name}
                maxLength={LEDGER_NAME_MAX_LENGTH} required />
            </label>
            <label>
              {t('ledger.currency')}
              <span className="ledger-select">
                <select className="ledger-field-control" name="currency" defaultValue={account?.currency ?? ''}
                  disabled={hasEntries} aria-describedby={hasEntries ? currencyHintId : undefined} required>
                  <option value="">{t('ledger.selectCurrency')}</option>
                  {account && !LEDGER_ACCOUNT_CURRENCIES.some((currency) => currency === account.currency) &&
                    <option value={account.currency}>{account.currency}</option>}
                  {LEDGER_ACCOUNT_CURRENCIES.map((currency) => <option key={currency}>{currency}</option>)}
                </select>
              </span>
              {hasEntries && <small id={currencyHintId} className="ledger-hint">{t('ledger.currencyLocked')}</small>}
            </label>
            <LedgerNamePicker label={t('ledger.counterparty')} names={getLedgerNames(accounts, 'counterparty')}
              value={counterparty} onChange={setCounterparty} isDisabled={isSaving} isOptional />
            <LedgerNamePicker label={t('ledger.trackedFor')} names={getLedgerNames(accounts, 'trackedFor')}
              value={trackedFor} onChange={setTrackedFor} isDisabled={isSaving} />
            {!account && (
              <>
                <label>
                  {t('ledger.openingBalance')}
                  <input className="ledger-field-control" name="openingBalance" value={openingBalance}
                    aria-describedby={openingHintId} onChange={(event) => setOpeningBalance(event.target.value)} />
                  <small id={openingHintId} className="ledger-hint">{t('ledger.openingBalanceHint')}</small>
                </label>
                <label>
                  {t('ledger.openingDate')}
                  <input className="ledger-field-control" name="openingDate" type="date" defaultValue={localLedgerDate()}
                    required={openingBalance.trim() !== ''} />
                </label>
              </>
            )}
          </fieldset>
        </form>
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" disabled={isSaving} onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" form={formId} className="btn btn-primary" disabled={isSaving}>{t('common.save')}</button>
        </div>
      </div>
    </dialog>
  );
};

export type AddEntryContext = { kind: 'home' } | { kind: 'account'; accountId: string };

interface EntryFormInput {
  accounts: LedgerAccount[];
  onSaved: (accountId: string) => void;
}

export interface AddEntryFormInput extends EntryFormInput {
  entry?: undefined;
  context: AddEntryContext;
  onSaveAccount: AccountModalProps['onSave'];
  onSaveEntry: (input: LedgerEntryInput) => Promise<void>;
}

export interface EditEntryFormInput extends EntryFormInput {
  entry: LedgerEntry;
  onSaveEntry: (input: LedgerEntryFields) => Promise<void>;
}

type EntryFormProps = (AddEntryFormInput | EditEntryFormInput) & {
  onCancel: () => void;
  onSavingChange: (isSaving: boolean) => void;
};

export const EntryForm = (props: EntryFormProps) => {
  const { accounts, entry, onSaved } = props;
  const { t } = useI18n();
  const [accountId, setAccountId] = useState(() => {
    if (props.entry) return props.entry.accountId;
    return props.context.kind === 'account' ? props.context.accountId : '';
  });
  const account = accounts.find(({ id }) => id === accountId);
  const [type, setType] = useState<LedgerEntryFields['type'] | ''>(entry?.type ?? '');
  const [amount, setAmount] = useState(() => entry && account ? editableLedgerAmount(entry.amountMinor, account.currency) : '');
  const [isCreatingAccount, setIsCreatingAccount] = useState(false);
  const { isSaving, error, submit } = useLedgerSubmission(props.onSavingChange);
  const isOpeningBalance = entry?.type === 'opening_balance';
  const amountMinor = account ? parseLedgerAmount(amount, account.currency, { allowSigned: isOpeningBalance }) : null;
  const hasInvalidAmount = Boolean(account && amount.trim() && !amountMinor);
  const amountHintId = useId();
  let amountHint = hasInvalidAmount ? t('ledger.invalidAmount') : null;
  if (isOpeningBalance) {
    amountHint = t(hasInvalidAmount ? 'ledger.invalidOpeningBalance' : 'ledger.openingBalanceHint');
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    const fields = new FormData(event.currentTarget);
    void submit(event, async () => {
      const input = {
        amount,
        date: String(fields.get('date') ?? ''),
        description: String(fields.get('description') ?? ''),
      };
      if (props.entry) {
        const entryType = props.entry.type === 'opening_balance' ? 'opening_balance' : type;
        if (!entryType) throw new LedgerError(t('ledger.selectTransaction'));
        await props.onSaveEntry({ ...input, type: entryType });
      } else {
        if (!isNewLedgerEntryType(type)) throw new LedgerError(t('ledger.selectTransaction'));
        await props.onSaveEntry({ ...input, accountId, type });
      }
      onSaved(accountId);
    });
  };

  return (
    <>
      <form className="ledger-entry-form" onSubmit={handleSubmit}>
        <div className="ledger-entry-form__fields">
          <fieldset className="ledger-fields" disabled={isSaving}>
            {!entry && props.context.kind === 'home' && <LedgerDropdown
              label={t('ledger.account')}
              value={account?.name ?? t('ledger.selectAccount')}
              isDisabled={isSaving}
              className="ledger-account-picker"
            >
              <ul className="move-destination-list ledger-dropdown__options">
                {accounts.map(({ id, name, currency }) => (
                  <li key={id}>
                    <button type="button" className={`move-destination${id === accountId ? ' is-selected' : ''}`}
                      aria-current={id === accountId ? 'true' : undefined} onClick={() => setAccountId(id)}>
                      {name} · {currency}
                    </button>
                  </li>
                ))}
                <li><button type="button" className="move-destination ledger-dropdown__add"
                  onClick={() => setIsCreatingAccount(true)}>+ {t('ledger.createAccount')}</button></li>
              </ul>
            </LedgerDropdown>}
            <label>
              {t('ledger.transaction')}
              <span className="ledger-select">
                <select className="ledger-field-control" name="type" value={type}
                  disabled={!account || isOpeningBalance} required onChange={(event) => {
                  const next = event.target.value;
                  setType(isNewLedgerEntryType(next) ? next : '');
                }}>
                  {isOpeningBalance ? (
                    <option value="opening_balance">{t('ledger.openingBalance')}</option>
                  ) : (
                    <>
                      <option value="">{t('ledger.selectTransaction')}</option>
                      <option value="money_given">{entryTypeLabel(t, 'money_given')}</option>
                      <option value="money_received">{entryTypeLabel(t, 'money_received')}</option>
                    </>
                  )}
                </select>
              </span>
            </label>
            <label>
              {t('ledger.amount')}{account && ` (${account.currency})`}
              <input className="ledger-field-control" name="amount" inputMode={isOpeningBalance ? 'text' : 'decimal'} value={amount} required
                aria-invalid={hasInvalidAmount || undefined}
                aria-describedby={amountHint ? amountHintId : undefined}
                onChange={(event) => setAmount(event.target.value)} />
            </label>
            {amountHint && <p id={amountHintId} className="ledger-hint">{amountHint}</p>}
            <label>{t('ledger.date')}
              <input className="ledger-field-control" name="date" type="date" defaultValue={entry?.date ?? localLedgerDate()} required />
            </label>
            <label className="ledger-entry-description">{t('ledger.description')}
              <textarea className="ledger-field-control" name="description" defaultValue={entry?.description} rows={3} />
            </label>
          </fieldset>
        </div>
        <div className="ledger-entry-footer">
          {error && <p role="alert">{error}</p>}
          <div className="ledger-actions">
            <button type="button" className="btn btn-outline" disabled={isSaving} onClick={props.onCancel}>{t('common.cancel')}</button>
            <button type="submit" className="btn btn-primary" disabled={isSaving || !account || hasInvalidAmount}>{t('common.save')}</button>
          </div>
        </div>
      </form>
      {!props.entry && isCreatingAccount && (
        <AccountModal accounts={accounts} onClose={() => setIsCreatingAccount(false)} onSave={props.onSaveAccount} onSaved={(id) => {
          setAccountId(id);
          setIsCreatingAccount(false);
        }} />
      )}
    </>
  );
};
