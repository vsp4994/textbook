import { useEffect, useState } from 'react';
import type { LedgerAccess } from '../features/ledger/ledgerAccess';
import type { LedgerDocument } from '../features/ledger/ledgerModel';
import type { searchLedgerEntries } from '../features/ledger/ledgerSearch';
import { useI18n } from '../i18n';

export interface LedgerSearchOptions {
  getLedgerSearchAccess: () => LedgerAccess | null;
}

type SearchState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; document: LedgerDocument | null; access: LedgerAccess; search: typeof searchLedgerEntries };

export const useLedgerSearch = (
  isOpen: boolean, query: string, getAccess: LedgerSearchOptions['getLedgerSearchAccess'],
) => {
  const { t, locale } = useI18n();
  const [state, setState] = useState<SearchState | null>(null);
  const [previousAccess, setPreviousAccess] = useState(() => getAccess);
  if (previousAccess !== getAccess) {
    setPreviousAccess(() => getAccess);
    setState(null);
  }

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    let expiryTimer: number | undefined;
    const load = async () => {
      const access = getAccess();
      if (!access) return;
      setState({ kind: 'loading' });
      if (access.authorization) {
        expiryTimer = window.setTimeout(() => {
          controller.abort();
          setState(null);
        }, Math.max(0, access.authorization.deadline - Date.now()));
      }
      let nextState: SearchState = { kind: 'error' };
      try {
        const { loadLedgerForSearch, searchLedgerEntries } = await import('../features/ledger/ledgerSearch');
        const document = await loadLedgerForSearch(access, signal);
        nextState = { kind: 'ready', document, access, search: searchLedgerEntries };
      } catch {
        nextState = { kind: 'error' };
      } finally {
        if (!signal.aborted) setState(nextState);
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(expiryTimer);
    };
  }, [isOpen, getAccess]);

  return {
    results: isOpen && state?.kind === 'ready'
      ? state.search(state.document, query, state.access.key, t, locale) : [],
    isLoading: state?.kind === 'loading',
    hasError: state?.kind === 'error',
  };
};
