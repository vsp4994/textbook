import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Toast } from '../../components/Toast';
import { useMediaQuery, WEB_VIEW_QUERY } from '../../hooks/useMediaQuery';
import { useI18n } from '../../i18n';
import { useHideFloatingSearch } from '../../search/FloatingSearchContext';
import { LedgerEntryBlocks, LedgerEntryTable } from './LedgerEntries';
import { LedgerDeleteModal } from './LedgerDeleteModal';
import { LedgerEntryActions } from './LedgerEntryActions';
import { AccountModal, EntryForm } from './LedgerForms';
import type { LedgerAccess } from './ledgerAccess';
import { accountStatusLabel, entryTypeLabel } from './ledgerLabels';
import {
  DEFAULT_LEDGER_TRACKED_FOR,
  formatLedgerAmount,
  summarizeLedger,
  summarizeLedgerBalances,
  type LedgerAccount,
  type LedgerAccountInput,
  type LedgerDeletion,
  type LedgerEntry,
} from './ledgerModel';
import { useLedger } from './useLedger';
import type { LedgerSyncStatus } from './ledgerStatus';
import './ledger.scss';

type LedgerPage =
  | { kind: 'home' }
  | { kind: 'add'; accountId: string }
  | { kind: 'edit'; entry: LedgerEntry }
  | { kind: 'details'; accountId: string };

type AccountSummary = ReturnType<typeof summarizeLedger>[number];

interface LedgerTotal {
  label: string;
  icon: string;
  amounts: readonly { currency: string; amount: number | bigint }[];
  isBalance?: boolean;
}

const balanceClassName = (amount: number | bigint): string =>
  amount < 0 ? 'ledger-balance--negative' : 'ledger-balance--nonnegative';

const LedgerTotals = ({ totals, isWebView }: { totals: readonly LedgerTotal[]; isWebView: boolean }) => {
  const { locale } = useI18n();
  return (
    <dl className="ledger-totals">
      {totals.map(({ label, icon, amounts, isBalance }) => (
        <div key={icon}>
          <dt title={isWebView ? undefined : label}>
            {!isWebView && <Icon name={icon} />}
            <span className="ledger-totals__label">{label}</span>
          </dt>
          {amounts.length === 0 && <dd className={isBalance ? balanceClassName(0) : undefined}>0</dd>}
          {amounts.map(({ currency, amount }) => (
            <dd key={currency} className={isBalance ? balanceClassName(amount) : undefined}>
              {formatLedgerAmount(amount, currency, locale, isWebView ? 'code' : 'symbol')}
            </dd>
          ))}
        </div>
      ))}
    </dl>
  );
};

const AccountDetails = ({ summary, isWebView, onEdit, onDelete }: {
  summary: AccountSummary;
  isWebView: boolean;
  onEdit: (entry: LedgerEntry) => void;
  onDelete: (entry: LedgerEntry) => void;
}) => {
  const { t, locale } = useI18n();
  const { account, balance, totalGiven, totalReceived, rows } = summary;
  const { currency } = account;
  const format = (amount: number) => formatLedgerAmount(amount, account.currency, locale);
  const totals: LedgerTotal[] = [
    { label: t('ledger.balance'), icon: 'ri-wallet-3-line', amounts: [{ currency, amount: balance }], isBalance: true },
    { label: t('ledger.totalGiven'), icon: 'ri-add-circle-line', amounts: [{ currency, amount: totalGiven }] },
    { label: t('ledger.totalReceived'), icon: 'ri-hand-coin-line', amounts: [{ currency, amount: totalReceived }] },
  ];
  const entryRows = rows.toReversed().map(({ entry, effect, remaining }) => ({
    entry,
    date: entry.date,
    transaction: entryTypeLabel(t, entry.type),
    description: entry.description || '—',
    amount: `${effect > 0 ? '+' : ''}${format(effect)}`,
    remaining: format(remaining),
    amountClassName: effect < 0 ? 'ledger-amount--negative' : 'ledger-amount--positive',
  }));
  const EntryView = isWebView ? LedgerEntryTable : LedgerEntryBlocks;
  return (
    <>
      <LedgerTotals totals={totals} isWebView={isWebView} />
      {entryRows.length === 0
        ? <p className="empty-state">{t('ledger.noTransactions')}</p>
        : <EntryView rows={entryRows} currency={currency} onEdit={onEdit} onDelete={onDelete} />}
    </>
  );
};

interface LedgerSearchTarget {
  entryId: string;
  accountId: string;
  token: number;
}

export const LedgerScope = ({ access, onClose, searchTarget, onSyncStatusChange }: {
  access: LedgerAccess;
  onClose: () => void;
  searchTarget: LedgerSearchTarget | null;
  onSyncStatusChange: (status: LedgerSyncStatus) => void;
}) => {
  const { t, locale } = useI18n();
  const isWebView = useMediaQuery(WEB_VIEW_QUERY);
  const { state, saveAccount, saveEntry, editAccount, editEntry, deleteItem, retry } = useLedger(access, onClose);
  const syncStatus = state.kind === 'ready' ? state.sync : state.kind;
  useEffect(() => { onSyncStatusChange(syncStatus); }, [syncStatus, onSyncStatusChange]);
  const [page, setPage] = useState<LedgerPage>({ kind: 'home' });
  const isEntryFormOpen = page.kind === 'add' || page.kind === 'edit';
  useHideFloatingSearch(isEntryFormOpen);
  const [previousSearchTarget, setPreviousSearchTarget] = useState<LedgerSearchTarget | null>(null);
  if (searchTarget !== previousSearchTarget) {
    setPreviousSearchTarget(searchTarget);
    if (searchTarget) setPage({ kind: 'details', accountId: searchTarget.accountId });
  }
  const [isCreatingAccount, setIsCreatingAccount] = useState(false);
  const [editingAccount, setEditingAccount] = useState<LedgerAccount | null>(null);
  const [deletion, setDeletion] = useState<LedgerDeletion | null>(null);
  const [isEntrySaving, setIsEntrySaving] = useState(false);
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const revealedSearchToken = useRef<number | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => { heading.current?.focus(); }, [page]);

  const document = state.kind === 'ready' ? state.snapshot.document : null;
  useEffect(() => {
    if (!document || !searchTarget || revealedSearchToken.current === searchTarget.token ||
        page.kind !== 'details' || page.accountId !== searchTarget.accountId) return;
    const row = globalThis.document.getElementById(`ledger-entry-${searchTarget.entryId}`);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    revealedSearchToken.current = searchTarget.token;
  }, [document, searchTarget, page, isWebView]);
  const summaries = document ? summarizeLedger(document) : [];
  const currentAccount = page.kind === 'details'
    ? summaries.find(({ account }) => account.id === page.accountId)
    : undefined;
  const editingAccountName = page.kind === 'edit'
    ? document?.accounts.find(({ id }) => id === page.entry.accountId)?.name
    : undefined;
  const getTitle = () => {
    if (page.kind === 'home') return t('ledger.title');
    if (page.kind === 'add') return t('ledger.addEntry');
    if (page.kind === 'edit') return t('ledger.editEntry');
    return currentAccount?.account.name ?? t('ledger.account');
  };
  const openAddEntry = () => {
    setPage({ kind: 'add', accountId: currentAccount?.account.id ?? '' });
  };
  const createAccount = async (input: LedgerAccountInput): Promise<string> => {
    const accountId = await saveAccount(input);
    setToast({ id: Date.now(), message: t('ledger.accountCreated', { account: input.name.trim() }) });
    return accountId;
  };

  return (
    <div className={`ledger${isEntryFormOpen ? ' ledger--entry-form' : ''}`}>
      <main className="ledger-view">
        <div className="ledger-heading">
          <div className="ledger-heading__title">
            {page.kind !== 'home' && (
              <button type="button" className="btn btn-outline ledger-heading__back"
                onClick={() => setPage({ kind: 'home' })}
                aria-label={t('ledger.backToLedger')} title={t('ledger.backToLedger')}>
                <Icon name="ri-arrow-left-line" />
              </button>
            )}
            <div>
              <h4 ref={heading} tabIndex={-1}>
                {getTitle()}{editingAccountName && <> • <small>{editingAccountName}</small></>}
              </h4>
              {currentAccount && (
                <small>
                  {accountStatusLabel(t, currentAccount.status)}
                  {currentAccount.account.counterparty && ` · ${currentAccount.account.counterparty}`}
                </small>
              )}
            </div>
          </div>
          {document && page.kind === 'edit' && (
            <LedgerEntryActions isDisabled={isEntrySaving}
              onDelete={() => setDeletion({ kind: 'entry', entry: page.entry })} />
          )}
          {document && (page.kind === 'home' || currentAccount) && (
            <div className="ledger-actions">
              <button type="button" className="btn btn-primary ledger-heading-action"
                aria-label={t('ledger.addEntry')} onClick={openAddEntry}>
                <Icon name="ri-file-add-line" className="ledger-heading-action__icon" />
                <span className="ledger-heading-action__label">{t('ledger.addEntry')}</span>
              </button>
              {currentAccount && (
                <>
                  <button type="button" className="btn btn-outline ledger-heading-action"
                    aria-label={t('ledger.editAccount')} onClick={() => setEditingAccount(currentAccount.account)}>
                    <Icon name="ri-edit-2-line" className="ledger-heading-action__icon" />
                    <span className="ledger-heading-action__label">{t('ledger.editAccount')}</span>
                  </button>
                  <button type="button" className="btn btn-outline ledger-heading-action ledger-delete-action"
                    aria-label={t('ledger.deleteAccount')} onClick={() => setDeletion({
                      kind: 'account', account: currentAccount.account, entries: currentAccount.rows.map(({ entry }) => entry),
                    })}>
                    <Icon name="ri-delete-bin-line" className="ledger-heading-action__icon" />
                    <span className="ledger-heading-action__label">{t('ledger.deleteAccount')}</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {state.kind === 'loading' && <p role="status">{t('common.loading')}</p>}
        {state.kind === 'unavailable' && <p role="alert">{state.message}</p>}
        {state.kind === 'ready' && state.sync === 'error' && (
          <div className="ledger-actions">
            <button type="button" className="btn btn-outline" onClick={retry}>{t('ledger.retry')}</button>
          </div>
        )}
        {state.kind === 'ready' && state.message && <p role="alert">{state.message}</p>}
        {document && page.kind === 'home' && (
          <LedgerTotals isWebView={isWebView} totals={[{
            label: t('ledger.balance'),
            icon: 'ri-wallet-3-line',
            amounts: summarizeLedgerBalances(summaries),
            isBalance: true,
          }]} />
        )}
        {document && page.kind === 'home' && (
          summaries.length ? (
            <ul className="ledger-accounts">
              {summaries.map(({ account, balance, status }) => (
                <li key={account.id}>
                  <button type="button" className="list-sidebar__item ledger-account" onClick={() =>
                    setPage({ kind: 'details', accountId: account.id })}>
                    <span>
                      <span>{account.name}</span>
                      <small>{accountStatusLabel(t, status)}{account.counterparty && ` · ${account.counterparty}`}</small>
                      {account.trackedFor !== DEFAULT_LEDGER_TRACKED_FOR &&
                        <small>{t('ledger.trackedFor')}: {account.trackedFor}</small>}
                    </span>
                    <span className={balanceClassName(balance)}>{formatLedgerAmount(balance, account.currency, locale)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty-state">
              <p>{t('ledger.noAccounts')}</p>
              <button type="button" className="btn btn-outline" onClick={() => setIsCreatingAccount(true)}>
                {t('ledger.createAccount')}
              </button>
            </div>
          )
        )}
        {document && isCreatingAccount && (
          <AccountModal accounts={document.accounts} onClose={() => setIsCreatingAccount(false)} onSave={createAccount} onSaved={(accountId) => {
            setIsCreatingAccount(false);
            setPage({ kind: 'details', accountId });
          }} />
        )}
        {document && editingAccount && (
          <AccountModal
            accounts={document.accounts}
            account={editingAccount}
            hasEntries={Boolean(currentAccount?.rows.length)}
            onClose={() => setEditingAccount(null)}
            onSave={async (input) => {
              await editAccount(editingAccount, input);
              return editingAccount.id;
            }}
            onSaved={() => setEditingAccount(null)}
          />
        )}
        {document && page.kind === 'add' && (
          <EntryForm accounts={document.accounts} initialAccountId={page.accountId} onSaveAccount={createAccount}
            onCancel={() => setPage(page.accountId ? { kind: 'details', accountId: page.accountId } : { kind: 'home' })}
            onSaveEntry={saveEntry} onSaved={(accountId) => {
              const account = document.accounts.find(({ id }) => id === accountId);
              if (account) setToast({ id: Date.now(), message: t('ledger.entryAdded', { account: account.name }) });
              setPage((current) => current === page ? { kind: 'details', accountId } : current);
            }} />
        )}
        {document && page.kind === 'edit' && (
          <EntryForm accounts={document.accounts} entry={page.entry}
            onSaveEntry={(input) => editEntry(page.entry, input)}
            onSavingChange={setIsEntrySaving}
            onCancel={() => setPage({ kind: 'details', accountId: page.entry.accountId })}
            onSaved={(accountId) => setPage((current) => current === page ? { kind: 'details', accountId } : current)} />
        )}
        {document && page.kind === 'details' && (
          currentAccount ? (
            <AccountDetails summary={currentAccount} isWebView={isWebView}
              onEdit={(entry) => setPage({ kind: 'edit', entry })}
              onDelete={(entry) => setDeletion({ kind: 'entry', entry })} />
          )
            : <p role="alert">{t('ledger.missingAccount')}</p>
        )}
        {deletion && (
          <LedgerDeleteModal
            title={t(deletion.kind === 'account' ? 'ledger.deleteAccount' : 'ledger.deleteEntry')}
            message={deletion.kind === 'account'
              ? t('ledger.confirmDeleteAccount', { account: deletion.account.name })
              : t('ledger.confirmDeleteEntry', {
                type: entryTypeLabel(t, deletion.entry.type), date: deletion.entry.date,
              })}
            onClose={() => setDeletion(null)}
            onConfirm={async () => {
              await deleteItem(deletion);
              if (deletion.kind === 'account') setPage({ kind: 'home' });
              if (deletion.kind === 'entry') {
                setPage((current) => current.kind === 'edit' && current.entry.id === deletion.entry.id
                  ? { kind: 'details', accountId: deletion.entry.accountId } : current);
              }
              setToast({ id: Date.now(), message: t(deletion.kind === 'account' ? 'ledger.accountDeleted' : 'ledger.entryDeleted') });
            }}
          />
        )}
      </main>
      {toast && <Toast key={toast.id} severity="success" message={toast.message} onClose={dismissToast} />}
    </div>
  );
};
