import { createGoogleApiService } from '../../api/googleApiService';
import type { TFunction } from '../../i18n';
import type { LedgerSearchResult } from '../../search/types';
import type { LedgerAccess } from './ledgerAccess';
import { entryTypeLabel } from './ledgerLabels';
import { formatLedgerAmount, migrateLedgerDocument, type LedgerDocument } from './ledgerModel';
import { readLedgerSnapshot } from './ledgerStorage';
import { findLedgerFile, reconcileLedger } from './ledgerSync';

export const loadLedgerForSearch = async (access: LedgerAccess, signal: AbortSignal): Promise<LedgerDocument | null> => {
  const { key, ownerUserId, authorization, isDevelopment } = access;
  const local = await readLedgerSnapshot(key, ownerUserId, signal);
  signal.throwIfAborted();
  if (isDevelopment || !navigator.onLine || !authorization) return local?.document ?? null;
  const api = createGoogleApiService({
    getAccessToken: () => signal.aborted ? null : authorization.getAccessToken(),
    onUnauthorized: (token) => authorization.invalidate(token),
  });
  const file = await findLedgerFile(api, signal);
  if (!file) return local?.document ?? null;
  const response = await api.request(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`, { signal },
  );
  const raw: unknown = await response.json();
  signal.throwIfAborted();
  const remote = migrateLedgerDocument(raw, ownerUserId);
  if (!local?.isDirty) return remote;
  return reconcileLedger(local.document, remote, local.syncBase, local.pendingDeletions);
};

export const searchLedgerEntries = (
  document: LedgerDocument | null, rawQuery: string, ownerKey: string,
  t: TFunction, locale: string,
): LedgerSearchResult[] => {
  const query = rawQuery.trim().toLocaleLowerCase(locale);
  if (!document || !query) return [];
  const accounts = new Map(document.accounts.map((account) => [account.id, account]));
  const results: LedgerSearchResult[] = [];
  for (const entry of document.entries) {
    const account = accounts.get(entry.accountId);
    if (!account) continue;
    const type = entryTypeLabel(t, entry.type);
    const amount = formatLedgerAmount(entry.amountMinor, account.currency, locale);
    const fields = [entry.description, entry.date, type, amount, account.currency,
      account.name, account.counterparty, account.trackedFor];
    if (!fields.some((value) => value?.toLocaleLowerCase(locale).includes(query))) continue;
    results.push({
      kind: 'entry', id: entry.id, accountId: account.id, ownerKey,
      title: entry.description?.trim() || type,
      context: [t('ledger.title'), account.name, entry.date, type, amount].join(' / '),
    });
    if (results.length === 100) break;
  }
  return results;
};
