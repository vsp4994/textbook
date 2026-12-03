import { useCallback, useEffect, useRef, useState } from 'react';
import * as dbStorage from '../indexedDbStorage';
import { BackendApiError } from '../api/backendApi';
import { ACTIVE_USER_STORAGE_KEY, GUEST_DOC_ID_KEY, STARRED_LIST_ID, type AppDocument } from '../types';
import { mergeDocuments } from '../sync/documentMerge';
import { createEmptyDocument, migrateDocument } from '../utils/documentUtils';

export interface ApplySyncResult {
  document: AppDocument;
  hasPendingLocalChanges: boolean;
}

export interface UseDocumentReturn {
  doc: AppDocument | null;
  activeListId: string;
  ownerUserId: string | null;
  isLoading: boolean;
  isDbAvailable: boolean;
  setActiveListId: (id: string) => void;
  updateDocument: (updatedDocument: AppDocument, isUserAction?: boolean) => void;
  getCurrentDocument: () => AppDocument | null;
  getOwnerUserId: () => string | null;
  setUserDocument: (userId: string, document: AppDocument, syncBase?: AppDocument) => Promise<boolean>;
  applySyncResult: (
    userId: string,
    syncStartDocument: AppDocument,
    syncedDocument: AppDocument
  ) => Promise<ApplySyncResult>;
  resetAfterLogout: () => Promise<void>;
}

const getStoredActiveUserId = (): string | null => {
  try {
    return localStorage.getItem(ACTIVE_USER_STORAGE_KEY);
  } catch {
    return null;
  }
};

const setStoredActiveUserId = (userId: string | null) => {
  try {
    if (userId) {
      localStorage.setItem(ACTIVE_USER_STORAGE_KEY, userId);
      return;
    }

    localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
  } catch {
    // IndexedDB remains authoritative if localStorage is unavailable.
  }
};

export const useDocument = (): UseDocumentReturn => {
  const [doc, setDoc] = useState<AppDocument | null>(null);
  const [activeListId, setActiveListId] = useState('');
  const [ownerUserId, setOwnerUserId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isDbAvailable, setIsDbAvailable] = useState(true);

  const docRef = useRef<AppDocument | null>(null);
  const ownerUserIdRef = useRef<string | null>(null);

  // Active-list navigation is in-memory state: the Starred view lives at the
  // synthetic STARRED_LIST_ID, which is never persisted on the document, so it
  // must survive document updates (see setDocumentState below). Track the value
  // in a ref so setters always read the latest navigation target.
  const activeListIdRef = useRef('');

  const updateActiveListId = useCallback((id: string) => {
    activeListIdRef.current = id;
    setActiveListId(id);
  }, []);

  const setDocumentState = useCallback(
    (document: AppDocument) => {
      docRef.current = document;
      setDoc(document);

      // Preserve the Starred view across document updates. Mutations made while
      // viewing "Starred" (check / delete / star) re-set the document's real
      // activeListId — the synthetic id in use here is never persisted — so
      // without this guard the user would be yanked back to the last-visited
      // list after every edit.
      const currentListId = activeListIdRef.current;

      const currentListExists = document.lists.some(
        (list) => list.id === currentListId
      );

      const savedListExists = document.lists.some(
        (list) => list.id === document.activeListId
      );

      let nextActiveListId = document.lists[0]?.id ?? '';

      if (savedListExists) {
        nextActiveListId = document.activeListId;
      }

      if (currentListExists || currentListId === STARRED_LIST_ID) {
        nextActiveListId = currentListId;
      }

      updateActiveListId(nextActiveListId);
    },
    [updateActiveListId]
  );

  const persistDocument = useCallback(async (document: AppDocument, userId: string | null) => {
    const saved = userId
      ? await dbStorage.saveUserDocument(userId, document)
      : await dbStorage.saveGuestDocument(document);

    setIsDbAvailable(saved);
  }, []);

  useEffect(() => {
    const loadApp = async () => {
      try {
        const db = await dbStorage.initDB();
        setIsDbAvailable(db !== null);

        const storedUserId = getStoredActiveUserId();
        const storedDocument = storedUserId
          ? await dbStorage.loadUserDocument(storedUserId)
          : await dbStorage.loadGuestDocument();

        const initialDocument = migrateDocument(storedDocument ?? createEmptyDocument());

        ownerUserIdRef.current = storedUserId;
        setOwnerUserId(storedUserId);
        setDocumentState(initialDocument);

        // Always persist the migrated (canonical) document on load so legacy fields
        // from previous document formats are normalized in
        // local storage too — otherwise stale data lingers in IndexedDB until the
        // next edit or sync rewrites it.
        await persistDocument(initialDocument, storedUserId);
      } catch {
        // Leave invalid stored bytes untouched; an empty replacement would hide
        // recoverable data. The existing storage warning explains the problem.
        setIsDbAvailable(false);
      } finally {
        setIsLoading(false);
      }
    };

    void loadApp();
  }, [persistDocument, setDocumentState]);

  const updateDocument = useCallback(
    (updatedDocument: AppDocument, isUserAction = true) => {
      const currentDocument = docRef.current;
      // This is also an in-memory revision guard. Increment for UI-only persisted changes too
      // so an in-flight sync can never replace a newer local state snapshot.
      const nextVersion =
        (currentDocument?.syncMetadata.documentVersion ?? updatedDocument.syncMetadata.documentVersion) + 1;

      const finalDocument: AppDocument = {
        ...updatedDocument,
        updatedAt: isUserAction ? new Date().toISOString() : updatedDocument.updatedAt,
        syncMetadata: {
          ...updatedDocument.syncMetadata,
          isDirty: isUserAction ? true : updatedDocument.syncMetadata.isDirty,
          documentVersion: nextVersion,
        },
      };

      setDocumentState(finalDocument);
      void persistDocument(finalDocument, ownerUserIdRef.current);
    },
    [persistDocument, setDocumentState]
  );

  const getCurrentDocument = useCallback(() => docRef.current, []);
  const getOwnerUserId = useCallback(() => ownerUserIdRef.current, []);

  const setUserDocument = useCallback(
    async (userId: string, document: AppDocument, syncBase?: AppDocument) => {
      const migratedDocument = migrateDocument(document);

      ownerUserIdRef.current = userId;
      setOwnerUserId(userId);
      setStoredActiveUserId(userId);
      setDocumentState(migratedDocument);
      // Landing on a different account is a deliberate context switch: always
      // navigate to that account's own last-active list, even if the previous
      // user was on the synthetic Starred view.
      updateActiveListId(migratedDocument.activeListId || migratedDocument.lists[0]?.id || '');
      const saved = syncBase
        ? await dbStorage.saveSyncedUserDocument(userId, migratedDocument, syncBase)
        : await dbStorage.saveUserDocument(userId, migratedDocument);
      setIsDbAvailable(saved);
      return saved;
    },
    [setDocumentState, updateActiveListId]
  );

  const applySyncResult = useCallback(
    async (
      userId: string,
      syncStartDocument: AppDocument,
      syncedDocument: AppDocument
    ): Promise<ApplySyncResult> => {
      if (ownerUserIdRef.current !== userId) {
        return { document: syncedDocument, hasPendingLocalChanges: false };
      }

      const latestDocument = docRef.current;
      if (!latestDocument) {
        const saved = await setUserDocument(userId, syncedDocument, syncedDocument);
        if (!saved) throw new BackendApiError(0, 'storage_unavailable');
        return { document: syncedDocument, hasPendingLocalChanges: false };
      }

      const didDocumentChangeDuringSync =
        latestDocument.syncMetadata.documentVersion !== syncStartDocument.syncMetadata.documentVersion ||
        latestDocument.updatedAt !== syncStartDocument.updatedAt;

      if (!didDocumentChangeDuringSync) {
        setDocumentState(syncedDocument);
        const saved = await dbStorage.saveSyncedUserDocument(userId, syncedDocument, syncedDocument);
        setIsDbAvailable(saved);
        if (!saved) throw new BackendApiError(0, 'storage_unavailable');
        return { document: syncedDocument, hasPendingLocalChanges: false };
      }

      // Preserve edits made while the network request was running.
      const mergedWithInFlightEdits = mergeDocuments(
        syncStartDocument,
        latestDocument,
        syncedDocument
      );

      setDocumentState(mergedWithInFlightEdits);
      const saved = await dbStorage.saveSyncedUserDocument(userId, mergedWithInFlightEdits, syncedDocument);
      setIsDbAvailable(saved);
      if (!saved) throw new BackendApiError(0, 'storage_unavailable');

      return { document: mergedWithInFlightEdits, hasPendingLocalChanges: true };
    },
    [setDocumentState, setUserDocument]
  );

  const resetAfterLogout = useCallback(async () => {
    // Finish old guest cleanup before publishing the new guest view. Otherwise
    // an edit in that new view could be overwritten by late cleanup writes.
    await dbStorage.deleteDocumentByKey(GUEST_DOC_ID_KEY);
    await dbStorage.deleteLegacyDocument();
    const emptyGuestDocument = createEmptyDocument();

    ownerUserIdRef.current = null;
    setOwnerUserId(null);
    setStoredActiveUserId(null);
    setDocumentState(emptyGuestDocument);
    // Logging out starts a fresh guest session, so leave the (now empty)
    // Starred view and land on the guest home instead.
    updateActiveListId('');

    await persistDocument(emptyGuestDocument, null);
  }, [persistDocument, setDocumentState, updateActiveListId]);

  return {
    doc,
    activeListId,
    ownerUserId,
    isLoading,
    isDbAvailable,
    setActiveListId: updateActiveListId,
    updateDocument,
    getCurrentDocument,
    getOwnerUserId,
    setUserDocument,
    applySyncResult,
    resetAfterLogout,
  };
};
