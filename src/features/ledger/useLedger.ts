import { useLayoutEffect, useRef, useState } from 'react';
import { createGoogleApiService, GoogleApiError } from '../../api/googleApiService';
import { GOOGLE_AUTH_STORAGE_KEY } from '../../auth/googleAuth';
import { ACTIVE_USER_STORAGE_KEY } from '../../types';
import type { LedgerAccess } from './ledgerAccess';
import {
  addLedgerAccount,
  addLedgerEntry,
  deleteLedgerItem,
  LedgerError,
  migrateLedgerDocument,
  updateLedgerAccount,
  updateLedgerEntry,
  type LedgerAccount,
  type LedgerAccountFields,
  type LedgerAccountInput,
  type LedgerEntry,
  type LedgerEntryFields,
  type LedgerEntryInput,
  type LedgerDocument,
  type LedgerDeletedRows,
  type LedgerDeletion,
} from './ledgerModel';
import { openLedgerStorage, type LedgerSnapshot, type LedgerStorage } from './ledgerStorage';
import { reconcileLedger, syncLedger } from './ledgerSync';

const SYNC_DEBOUNCE_MS = 1500;

type StoreState =
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ready'; snapshot: LedgerSnapshot; sync: 'local' | 'pending' | 'syncing' | 'synced' | 'error'; message?: string };

interface LedgerActions {
  saveAccount: (input: LedgerAccountInput) => Promise<string>;
  saveEntry: (input: LedgerEntryInput) => Promise<void>;
  editAccount: (original: LedgerAccount, input: LedgerAccountFields) => Promise<void>;
  editEntry: (original: LedgerEntry, input: LedgerEntryFields) => Promise<void>;
  deleteItem: (deletion: LedgerDeletion) => Promise<void>;
  retry: () => void;
}

const reopenMessage = 'Ledger storage is unavailable. Reopen Ledger to retry.';

export const useLedger = (access: LedgerAccess, onClose: () => void) => {
  const [state, setState] = useState<StoreState>({ kind: 'loading' });
  const actions = useRef<LedgerActions | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const { authorization, isDevelopment, isGoogleUser, key, ownerUserId } = access;
    let storage: LedgerStorage | null = null;
    let snapshot: LedgerSnapshot | null = null;
    let isSyncing = false;
    let syncTimer: number | undefined;

    const stop = () => {
      controller.abort();
      window.clearTimeout(syncTimer);
      snapshot = null;
      storage = null;
    };
    const closeOnAuthorizationLoss = () => {
      if (signal.aborted) return;
      stop();
      onClose();
    };
    const isActive = (): boolean => {
      if (signal.aborted) return false;
      if (!isGoogleUser || authorization?.getAccessToken()) return true;
      closeOnAuthorizationLoss();
      return false;
    };
    const guard = () => {
      if (!isActive()) throw new LedgerError('Ledger access has ended.');
    };
    const api = !isDevelopment && authorization ? createGoogleApiService({
      getAccessToken: () => isActive() ? authorization.getAccessToken() : null,
      onUnauthorized: (token) => {
        if (signal.aborted) return;
        authorization.invalidate(token);
        closeOnAuthorizationLoss();
      },
    }) : null;

    const publish = (sync: Extract<StoreState, { kind: 'ready' }>['sync'], message?: string) => {
      if (snapshot && isActive()) setState({ kind: 'ready', snapshot, sync, message });
    };
    const runSync = async () => {
      const activeStorage = storage;
      if (!api || !activeStorage || !isActive() || isSyncing) return;
      window.clearTimeout(syncTimer);
      isSyncing = true;
      publish('syncing');
      let shouldSyncAgain = false;
      const syncLatest = async () => {
        guard();
        if (!navigator.onLine) throw new LedgerError('Offline. Retry Ledger sync when you’re back online.');
        const start = await activeStorage.update((current) => current);
        const result = await syncLedger(api, start, signal);
        guard();
        snapshot = await activeStorage.update((current) => {
          guard();
          if (current.revision !== start.revision) {
            if (!current.isDirty) return current;
            // Rebase edits made while Drive was in flight against what it accepted.
            const document = reconcileLedger(current.document, result.document, start.document, current.pendingDeletions);
            shouldSyncAgain = document !== result.document;
            return {
              document,
              remoteFile: result.remoteFile,
              isDirty: shouldSyncAgain,
              syncBase: shouldSyncAgain ? result.document : undefined,
              pendingDeletions: shouldSyncAgain ? current.pendingDeletions : undefined,
              revision: crypto.randomUUID(),
            };
          }
          if (!current.isDirty && current.remoteFile?.id === result.remoteFile.id &&
              current.remoteFile.version === result.remoteFile.version) return current;
          return { ...result, isDirty: false, revision: crypto.randomUUID() };
        });
        publish(snapshot.isDirty ? 'pending' : 'synced');
      };

      try {
        if (navigator.locks) await navigator.locks.request(`textbook-ledger/${key}`, { signal }, syncLatest);
        else await syncLatest();
      } catch (error: unknown) {
        if (isActive()) {
          const message = error instanceof LedgerError
            ? error.message
            : error instanceof GoogleApiError && error.status === 403
              ? 'Google Drive denied access. Check your Drive permissions and retry Ledger sync.'
              : 'Unable to confirm Ledger sync with Google Drive. Retry when Drive is available.';
          publish('error', message);
        }
      } finally {
        isSyncing = false;
        if (shouldSyncAgain && isActive()) scheduleSync();
      }
    };
    const scheduleSync = () => {
      if (!api || !isActive()) return;
      window.clearTimeout(syncTimer);
      syncTimer = window.setTimeout(() => { void runSync(); }, SYNC_DEBOUNCE_MS);
    };

    const save = async (apply: (document: LedgerDocument) => LedgerDocument, removed?: LedgerDeletedRows) => {
      guard();
      if (!storage) throw new LedgerError(reopenMessage);
      let didChange = false;
      snapshot = await storage.update((current) => {
        guard();
        const next = apply(current.document);
        if (next === current.document) return current;
        didChange = true;
        const pending = current.pendingDeletions;
        return {
          ...current,
          document: migrateLedgerDocument(next, ownerUserId),
          isDirty: true,
          syncBase: current.isDirty || !current.remoteFile ? current.syncBase : current.document,
          // Keep the confirmed rows until Drive acknowledges the deletion, even
          // if the row was first uploaded in a request that lost its response.
          pendingDeletions: api && removed ? {
            accounts: [...(pending?.accounts ?? []), ...removed.accounts],
            entries: [...(pending?.entries ?? []), ...removed.entries],
          } : pending,
          revision: crypto.randomUUID(),
        };
      });
      guard();
      if (!didChange) return;
      publish(isDevelopment ? 'local' : isSyncing ? 'syncing' : 'pending');
      scheduleSync();
    };
    actions.current = {
      saveAccount: async (input) => {
        let accountId = '';
        await save((document) => {
          const result = addLedgerAccount(document, input);
          accountId = result.account.id;
          return result.document;
        });
        return accountId;
      },
      saveEntry: (input) => save((document) => addLedgerEntry(document, input)),
      editAccount: (original, input) => save((document) => updateLedgerAccount(document, original, input)),
      editEntry: (original, input) => save((document) => updateLedgerEntry(document, original, input)),
      deleteItem: (deletion) => save(
        (document) => deleteLedgerItem(document, deletion),
        deletion.kind === 'account'
          ? { accounts: [deletion.account], entries: deletion.entries }
          : { accounts: [], entries: [deletion.entry] },
      ),
      retry: () => { void runSync(); },
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ACTIVE_USER_STORAGE_KEY) {
        if (event.newValue !== (isGoogleUser ? ownerUserId : null) || event.key === null) {
          closeOnAuthorizationLoss();
        }
      } else if (event.key === GOOGLE_AUTH_STORAGE_KEY) {
        if (isGoogleUser) isActive();
        else if (event.newValue) closeOnAuthorizationLoss();
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('focus', isActive);
    const expiryTimer = authorization && window.setTimeout(isActive, Math.max(0, authorization.deadline - Date.now()));

    const initialize = async () => {
      try {
        // Defer opening IndexedDB so a discarded StrictMode mount stays inert.
        await Promise.resolve();
        if (!isActive()) return;
        storage = await openLedgerStorage(key, ownerUserId, signal);
        guard();
        snapshot = await storage.update((current) => current);
        publish(api ? 'pending' : 'local');
        await runSync();
      } catch (error: unknown) {
        if (isActive()) {
          setState({ kind: 'unavailable', message: error instanceof LedgerError ? error.message : reopenMessage });
        }
      }
    };
    void initialize();

    return () => {
      stop();
      actions.current = null;
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', isActive);
      if (expiryTimer !== null) window.clearTimeout(expiryTimer);
    };
  }, [access, onClose]);

  return {
    state,
    saveAccount: async (input: LedgerAccountInput): Promise<string> => {
      if (!actions.current) throw new LedgerError(reopenMessage);
      return actions.current.saveAccount(input);
    },
    saveEntry: async (input: LedgerEntryInput): Promise<void> => {
      if (!actions.current) throw new LedgerError(reopenMessage);
      await actions.current.saveEntry(input);
    },
    editAccount: async (original: LedgerAccount, input: LedgerAccountFields): Promise<void> => {
      if (!actions.current) throw new LedgerError(reopenMessage);
      await actions.current.editAccount(original, input);
    },
    editEntry: async (original: LedgerEntry, input: LedgerEntryFields): Promise<void> => {
      if (!actions.current) throw new LedgerError(reopenMessage);
      await actions.current.editEntry(original, input);
    },
    deleteItem: async (deletion: LedgerDeletion): Promise<void> => {
      if (!actions.current) throw new LedgerError(reopenMessage);
      await actions.current.deleteItem(deletion);
    },
    retry: () => actions.current?.retry(),
  };
};
