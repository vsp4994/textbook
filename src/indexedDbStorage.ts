import {
  DB_NAME, DB_VERSION, STORE_NAME, LEGACY_DOC_ID_KEY, GUEST_DOC_ID_KEY,
  USER_DOC_ID_PREFIX, SYNC_BASE_ID_PREFIX, type AppDocument,
} from './types';
import { isAppDocument } from './utils/documentUtils';

const inMemoryStore = new Map<string, AppDocument>();
// A failed write must shadow the older disk value for this page's lifetime.
const memoryOnlyKeys = new Set<string>();
let pendingWrites: Promise<void> = Promise.resolve();
let isDbAvailable = true;
let dbPromise: Promise<IDBDatabase | null> | null = null;

export const getUserDocumentKey = (userId: string): string => `${USER_DOC_ID_PREFIX}${userId}`;
export const getSyncBaseKey = (userId: string): string => `${SYNC_BASE_ID_PREFIX}${userId}`;
export const getDbAvailability = (): boolean => isDbAvailable;

export const initDB = (): Promise<IDBDatabase | null> => {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (!globalThis.indexedDB) { isDbAvailable = false; resolve(null); return; }
    let settled = false;
    const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    const fail = () => { settled = true; isDbAvailable = false; resolve(null); };
    request.onerror = fail;
    request.onblocked = fail;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      const database = request.result;
      database.onversionchange = () => { database.close(); dbPromise = null; };
      isDbAvailable = true;
      resolve(database);
    };
  });
  return dbPromise;
};

// One queue orders local writes and two-record sync commits in this JS context.
// It does not claim to coordinate simultaneous editing in independent tabs.
export const flushStorageWrites = async (): Promise<void> => {
  let batch: Promise<void>;
  do {
    batch = pendingWrites;
    await batch;
  } while (batch !== pendingWrites);
};

const writeEntries = async (entries: [string, AppDocument | null][]): Promise<boolean> => {
  const snapshots = entries.map(([key, value]): [string, AppDocument | null] => [key, value && structuredClone(value)]);
  for (const [key, value] of snapshots) {
    if (value) inMemoryStore.set(key, value);
    else inMemoryStore.delete(key);
  }
  const operation = pendingWrites.then(async () => {
    const db = await initDB();
    if (!db) return false;
    return new Promise<boolean>((resolve) => {
      try {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => resolve(false);
        transaction.onabort = () => resolve(false);
        try {
          const store = transaction.objectStore(STORE_NAME);
          for (const [key, value] of snapshots) {
            if (value) store.put(value, key);
            else store.delete(key);
          }
        } catch {
          // Synchronous clone/transaction errors must roll back earlier puts too.
          transaction.abort();
          resolve(false);
        }
      } catch { resolve(false); }
    });
  }).catch(() => false);
  pendingWrites = operation.then((saved) => {
    for (const [key] of snapshots) {
      if (saved) memoryOnlyKeys.delete(key);
      else memoryOnlyKeys.add(key);
    }
  });
  return operation;
};

export const loadDocumentByKey = async (key: string): Promise<AppDocument | null> => {
  await flushStorageWrites();
  const fallback = () => structuredClone(inMemoryStore.get(key) ?? null);
  if (memoryOnlyKeys.has(key)) return fallback();
  const db = await initDB();
  if (!db) return fallback();
  return new Promise((resolve, reject) => {
    try {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
      request.onsuccess = () => {
        const value: unknown = request.result;
        if (value === undefined) { resolve(null); return; }
        // Never silently turn an invalid notebook into an empty one and save it.
        if (!isAppDocument(value)) { reject(new Error('Invalid stored notebook')); return; }
        resolve(structuredClone(value));
      };
      request.onerror = () => resolve(fallback());
    } catch { resolve(fallback()); }
  });
};

export const saveDocumentByKey = (key: string, document: AppDocument): Promise<boolean> =>
  writeEntries([[key, document]]);
export const deleteDocumentByKey = (key: string): Promise<boolean> => writeEntries([[key, null]]);

export const loadGuestDocument = async (): Promise<AppDocument | null> => {
  const guest = await loadDocumentByKey(GUEST_DOC_ID_KEY);
  if (guest) return guest;
  const legacy = await loadDocumentByKey(LEGACY_DOC_ID_KEY);
  if (legacy) await saveDocumentByKey(GUEST_DOC_ID_KEY, legacy);
  return legacy;
};
export const saveGuestDocument = (document: AppDocument): Promise<boolean> => saveDocumentByKey(GUEST_DOC_ID_KEY, document);
export const loadUserDocument = (userId: string): Promise<AppDocument | null> => loadDocumentByKey(getUserDocumentKey(userId));
export const saveUserDocument = (userId: string, document: AppDocument): Promise<boolean> => saveDocumentByKey(getUserDocumentKey(userId), document);
export const deleteUserDocument = (userId: string): Promise<boolean> => deleteDocumentByKey(getUserDocumentKey(userId));
export const loadSyncBase = (userId: string): Promise<AppDocument | null> => loadDocumentByKey(getSyncBaseKey(userId));
export const saveSyncBase = (userId: string, document: AppDocument): Promise<boolean> => saveDocumentByKey(getSyncBaseKey(userId), document);
export const deleteSyncBase = (userId: string): Promise<boolean> => deleteDocumentByKey(getSyncBaseKey(userId));
export const deleteLegacyDocument = (): Promise<boolean> => deleteDocumentByKey(LEGACY_DOC_ID_KEY);

/** A crash must not leave a new sync base paired with an older local notebook. */
export const saveSyncedUserDocument = (
  userId: string, document: AppDocument, syncBase: AppDocument,
): Promise<boolean> => writeEntries([
  [getUserDocumentKey(userId), document], [getSyncBaseKey(userId), syncBase],
]);
