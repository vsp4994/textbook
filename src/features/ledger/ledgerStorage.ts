import {
  createEmptyLedger,
  isLedgerAccount,
  isLedgerEntry,
  isLedgerRecord,
  isLegacyLedgerDocument,
  LedgerError,
  migrateLedgerDocument,
  type LedgerDeletedRows,
  type LedgerDocument,
} from './ledgerModel';

const DB_NAME = 'textbook-ledger';
const DB_VERSION = 1;
const STORE_NAME = 'ledger-documents';
const STORAGE_ERROR = 'Ledger data could not be saved or read in this browser. Check browser storage and retry.';

export interface LedgerRemoteFile {
  id: string;
  version: string;
}

export interface LedgerSnapshot {
  revision: string;
  document: LedgerDocument;
  isDirty: boolean;
  remoteFile: LedgerRemoteFile | null;
  syncBase?: LedgerDocument;
  pendingDeletions?: LedgerDeletedRows;
}

export const isLedgerRemoteFile = (value: unknown): value is LedgerRemoteFile =>
  isLedgerRecord(value) && typeof value.id === 'string' && value.id.trim().length > 0 &&
  typeof value.version === 'string' && /^\d+$/.test(value.version);

const readPendingDeletions = (value: unknown, document: LedgerDocument): LedgerDeletedRows | undefined => {
  if (value === undefined) return undefined;
  if (!isLedgerRecord(value) || !Array.isArray(value.accounts) || !value.accounts.every(isLedgerAccount) ||
      !Array.isArray(value.entries) || !value.entries.every(isLedgerEntry)) {
    throw new LedgerError('The local Ledger contains invalid pending deletions.');
  }
  const ids = new Set([...document.accounts, ...document.entries].map(({ id }) => id));
  for (const { id } of [...value.accounts, ...value.entries]) {
    if (ids.has(id)) throw new LedgerError('The local Ledger contains conflicting pending deletions.');
    ids.add(id);
  }
  return { accounts: value.accounts, entries: value.entries };
};

const readSnapshot = (value: unknown, ownerUserId: string): { snapshot: LedgerSnapshot; didMigrate: boolean } => {
  if (!isLedgerRecord(value) || typeof value.revision !== 'string' || value.revision.length === 0 ||
      typeof value.isDirty !== 'boolean' || (value.remoteFile !== null && !isLedgerRemoteFile(value.remoteFile))) {
    throw new LedgerError('The local Ledger record is invalid. No stored data was replaced.');
  }
  const document = migrateLedgerDocument(value.document, ownerUserId);
  const didMigrateDocument = isLegacyLedgerDocument(value.document);
  const shouldSyncUpgrade = didMigrateDocument && value.remoteFile !== null;
  const syncBase = value.syncBase === undefined ? undefined : migrateLedgerDocument(value.syncBase, ownerUserId);
  return {
    didMigrate: didMigrateDocument || isLegacyLedgerDocument(value.syncBase),
    snapshot: {
      revision: value.revision,
      document,
      isDirty: value.isDirty || shouldSyncUpgrade,
      remoteFile: value.remoteFile,
      // Remember the migrated clean state without skipping the old Drive revision.
      syncBase: shouldSyncUpgrade && !value.isDirty ? document : syncBase,
      pendingDeletions: readPendingDeletions(value.pendingDeletions, document),
    },
  };
};

const openLedgerDatabase = (signal: AbortSignal): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  let isBlocked = false;
  request.onblocked = () => {
    isBlocked = true;
    reject(new LedgerError(STORAGE_ERROR));
  };
  request.onerror = () => reject(new LedgerError(STORAGE_ERROR));
  request.onupgradeneeded = () => {
    if (signal.aborted || isBlocked) request.transaction?.abort();
    else request.result.createObjectStore(STORE_NAME);
  };
  request.onsuccess = () => {
    const database = request.result;
    database.onversionchange = () => database.close();
    if (signal.aborted || isBlocked) {
      database.close();
      reject(new LedgerError(STORAGE_ERROR));
      return;
    }
    resolve(database);
  };
});

export const openLedgerStorage = async (key: string, ownerUserId: string, signal: AbortSignal) => {
  const database = await openLedgerDatabase(signal);
  const close = () => database.close();
  if (signal.aborted) close();
  else signal.addEventListener('abort', close, { once: true });

  const update = (apply: (current: LedgerSnapshot) => LedgerSnapshot): Promise<LedgerSnapshot> =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      let saved: LedgerSnapshot;
      let failure: unknown;
      const abort = () => {
        try {
          transaction.abort();
        } catch (error: unknown) {
          // A transaction can already be committed when its completion event is queued.
          if (!(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error;
        }
      };
      signal.addEventListener('abort', abort, { once: true });
      transaction.onabort = () => {
        signal.removeEventListener('abort', abort);
        reject(failure ?? new LedgerError(STORAGE_ERROR));
      };
      transaction.oncomplete = () => {
        signal.removeEventListener('abort', abort);
        resolve(saved);
      };
      const request = store.get(key);
      request.onsuccess = () => {
        try {
          const value: unknown = request.result;
          const record = value === undefined
            ? {
              didMigrate: false,
              snapshot: {
                revision: crypto.randomUUID(),
                document: createEmptyLedger(ownerUserId),
                isDirty: false,
                remoteFile: null,
              },
            }
            : readSnapshot(value, ownerUserId);
          const current = record.snapshot;
          saved = apply(current);
          // Read, validate, and commit inside one transaction across tabs.
          if (saved !== current || value === undefined || record.didMigrate) store.put(saved, key);
        } catch (error: unknown) {
          failure = error;
          transaction.abort();
        }
      };
    });

  return { update };
};

export type LedgerStorage = Awaited<ReturnType<typeof openLedgerStorage>>;

// Searching must not create a Ledger database, migrate records on disk, or start sync.
export const readLedgerSnapshot = async (
  key: string, ownerUserId: string, signal: AbortSignal,
): Promise<LedgerSnapshot | null> => {
  if (!(await indexedDB.databases()).some(({ name }) => name === DB_NAME)) return null;
  signal.throwIfAborted();
  const database = await openLedgerDatabase(signal);
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
      request.onerror = () => reject(new LedgerError(STORAGE_ERROR));
      request.onsuccess = () => {
        try {
          signal.throwIfAborted();
          const value: unknown = request.result;
          resolve(value === undefined ? null : readSnapshot(value, ownerUserId).snapshot);
        } catch (error: unknown) {
          reject(error);
        }
      };
    });
  } finally {
    database.close();
  }
};
