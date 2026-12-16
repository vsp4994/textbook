import {
  DB_NAME,
  DB_VERSION,
  STORE_NAME,
  LEGACY_DOC_ID_KEY,
  GUEST_DOC_ID_KEY,
  USER_DOC_ID_PREFIX,
  SYNC_BASE_ID_PREFIX,
  type AppDocument,
} from './types';

const inMemoryStore = new Map<string, AppDocument>();
const writeQueues = new Map<string, Promise<boolean>>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

export const getUserDocumentKey = (userId: string): string => `${USER_DOC_ID_PREFIX}${userId}`;
export const getSyncBaseKey = (userId: string): string => `${SYNC_BASE_ID_PREFIX}${userId}`;

export const initDB = (): Promise<IDBDatabase | null> => {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      resolve(null);
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = window.indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }

    request.onerror = () => {
      resolve(null);
    };

    request.onblocked = () => {
      resolve(null);
    };

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };
  });

  return dbPromise;
};

const readFromDb = async (key: string): Promise<AppDocument | null> => {
  const db = await initDB();
  if (!db) return inMemoryStore.get(key) ?? null;

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).get(key);

    request.onsuccess = () => resolve((request.result as AppDocument | undefined) ?? null);
    request.onerror = () => reject(new Error('Local data could not be read from IndexedDB.'));
  });
};

const writeDocuments = async (
  changes: ReadonlyMap<string, AppDocument | null>,
  { canCommit = (): boolean => true, useMemoryFallback = false } = {}
): Promise<boolean> => {
  const keys = [...changes.keys()];
  const nextWrite = Promise.all(keys.map((key) => writeQueues.get(key))).then(async () => {
    const db = await initDB();
    if (!db) {
      if (useMemoryFallback) {
        for (const [key, document] of changes) {
          if (document) inMemoryStore.set(key, document);
          else inMemoryStore.delete(key);
        }
      }
      return false;
    }

    if (!canCommit()) return false;

    return new Promise<boolean>((resolve) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      transaction.oncomplete = () => resolve(true);
      transaction.onabort = () => resolve(false);

      const store = transaction.objectStore(STORE_NAME);
      try {
        for (const [key, document] of changes) {
          const request = document ? store.put(document, key) : store.delete(key);
          request.onsuccess = () => {
            if (!canCommit()) transaction.abort();
          };
        }
      } catch {
        // A synchronous error scheduling a request must also roll back earlier puts/deletes.
        transaction.abort();
      }
    });
  }).catch(() => false);

  for (const key of keys) writeQueues.set(key, nextWrite);

  try {
    return await nextWrite;
  } finally {
    for (const key of keys) {
      if (writeQueues.get(key) === nextWrite) writeQueues.delete(key);
    }
  }
};

export const flushStorageWrites = async (key?: string): Promise<void> => {
  if (key) {
    await writeQueues.get(key);
    return;
  }

  await Promise.all(writeQueues.values());
};

export const loadDocumentByKey = async (key: string): Promise<AppDocument | null> => {
  await flushStorageWrites(key);
  const document = await readFromDb(key);
  return document ? structuredClone(document) : null;
};

export const saveDocumentByKey = async (key: string, document: AppDocument): Promise<boolean> => {
  const snapshot = structuredClone(document);
  return writeDocuments(new Map([[key, snapshot]]), { useMemoryFallback: true });
};

export const deleteDocumentByKey = (key: string): Promise<boolean> =>
  writeDocuments(new Map([[key, null]]), { useMemoryFallback: true });

export const loadGuestDocument = async (): Promise<AppDocument | null> => {
  const guestDocument = await loadDocumentByKey(GUEST_DOC_ID_KEY);
  if (guestDocument) return guestDocument;

  const legacyDocument = await loadDocumentByKey(LEGACY_DOC_ID_KEY);
  if (!legacyDocument) return null;

  // Copy, don't delete: keeping the old key is a deliberate recovery safety net.
  await saveDocumentByKey(GUEST_DOC_ID_KEY, legacyDocument);
  return legacyDocument;
};

export const saveGuestDocument = (document: AppDocument): Promise<boolean> =>
  saveDocumentByKey(GUEST_DOC_ID_KEY, document);

export const loadUserDocument = (userId: string): Promise<AppDocument | null> =>
  loadDocumentByKey(getUserDocumentKey(userId));

export const saveUserDocument = (userId: string, document: AppDocument): Promise<boolean> =>
  saveDocumentByKey(getUserDocumentKey(userId), document);

export const loadSyncBase = (userId: string): Promise<AppDocument | null> =>
  loadDocumentByKey(getSyncBaseKey(userId));

export const saveUserSyncSnapshot = (
  userId: string,
  document: AppDocument,
  syncBase: AppDocument
): Promise<boolean> =>
  writeDocuments(new Map([
    [getUserDocumentKey(userId), document],
    [getSyncBaseKey(userId), syncBase],
  ]));

export const resetAccountDocuments = (
  userId: string,
  guestDocument: AppDocument,
  canCommit: () => boolean
): Promise<boolean> =>
  writeDocuments(new Map([
    [getUserDocumentKey(userId), null],
    [getSyncBaseKey(userId), null],
    [GUEST_DOC_ID_KEY, guestDocument],
    [LEGACY_DOC_ID_KEY, null],
  ]), { canCommit });

export const deleteLegacyDocument = (): Promise<boolean> =>
  deleteDocumentByKey(LEGACY_DOC_ID_KEY);
