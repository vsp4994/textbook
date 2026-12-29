import type { TFunction } from '../../i18n';
import type { LedgerAccountStatus, LedgerEntryType } from './ledgerModel';

const ACCOUNT_STATUS_LABELS = {
  credit: 'ledger.credit',
  debt: 'ledger.debt',
  settled: 'ledger.settled',
} as const;

const ENTRY_TYPE_LABELS = {
  opening_balance: 'ledger.openingBalance',
  money_given: 'ledger.moneyGiven',
  money_received: 'ledger.moneyReceived',
} as const;

export const accountStatusLabel = (t: TFunction, status: LedgerAccountStatus): string => t(ACCOUNT_STATUS_LABELS[status]);

export const entryTypeLabel = (t: TFunction, type: LedgerEntryType): string => t(ENTRY_TYPE_LABELS[type]);
