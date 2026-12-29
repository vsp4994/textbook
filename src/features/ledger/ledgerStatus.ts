import type { TranslationKey } from '../../i18n';
import type { SyncStatus } from '../../types';

export type LedgerSyncStatus = 'loading' | 'unavailable' | 'local' | 'pending' | 'syncing' | 'synced' | 'error';

export const LEDGER_HEADER_STATUS: Record<LedgerSyncStatus, { status: SyncStatus; label: TranslationKey }> = {
  loading: { status: 'syncing', label: 'common.loading' },
  unavailable: { status: 'error', label: 'ledger.syncError' },
  local: { status: 'local-only', label: 'ledger.local' },
  pending: { status: 'syncing', label: 'ledger.pending' },
  syncing: { status: 'syncing', label: 'ledger.syncing' },
  synced: { status: 'synced', label: 'ledger.synced' },
  error: { status: 'error', label: 'ledger.syncError' },
};
