import { useCallback, useEffect, useRef, useState } from 'react';
import * as dbStorage from '../indexedDbStorage';
import { ACTIVE_USER_STORAGE_KEY, GUEST_DOC_ID_KEY, STARRED_LIST_ID, type AppDocument } from '../types';
import { documentsHaveSameContent, mergeDocuments } from '../sync/documentMerge';
import { createEmptyDocument, isAppDocument, migrateDocument } from '../utils/documentUtils';

const LOCAL_SYNC_WRITE_ERROR = 'Google Drive sync could not be saved to IndexedDB. Keep this tab open and retry.';
const MAX_ADOPTION_ATTEMPTS = 3;

export interface UseDocumentReturn {
  doc: AppDocument | null;
  activeListId: string;
  ownerUserId: string | null;
  isLoading: boolean;
  isDbAvailable: boolean;
  setActiveListId: (id: string) => void;
  updateDocument: (updatedDocument: AppDocument, isUserAction?: boolean) => void;
  getCurrentDocument: () => AppDocument | null;
  getDocumentOwner: () => string | null;
  applySyncResult: (
    userId: string,
    syncStartDocument: AppDocument,
    syncedDocument: AppDocument,
    remoteFileId: string,
    isSyncBaseCurrent: boolean
  ) => Promise<void>;
  resetAfterLogout: (userId: string, syncedDocument: AppDocument) => Promise<boolean>;
}

const getStoredActiveUserId = (): string | null => {
  try {
    return localStorage.getItem(ACTIVE_USER_STORAGE_KEY);
  } catch {
    return null;
  }
};

const setStoredActiveUserId = (userId: string | null): boolean => {
  try {
    if (userId) {
      localStorage.setItem(ACTIVE_USER_STORAGE_KEY, userId);
      return true;
    }

    localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
    return true;
  } catch {
    return false;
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
  const persistedDocumentRef = useRef<AppDocument | null>(null);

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

    if (docRef.current === document) {
      if (saved) persistedDocumentRef.current = document;
      setIsDbAvailable(saved);
    }
  }, []);

  useEffect(() => {
    let isCancelled = false;
    const loadApp = async () => {
      const storedUserId = getStoredActiveUserId();
      try {
        const db = await dbStorage.initDB();
        const storedDocument = storedUserId
          ? await dbStorage.loadUserDocument(storedUserId)
          : await dbStorage.loadGuestDocument();
        const recoveryBase = storedUserId && !storedDocument
          ? await dbStorage.loadSyncBase(storedUserId)
          : null;

        if (isCancelled) return;
        const initialDocument = migrateDocument(
          storedDocument ?? (isAppDocument(recoveryBase) ? recoveryBase : createEmptyDocument())
        );

        ownerUserIdRef.current = storedUserId;
        setOwnerUserId(storedUserId);
        setDocumentState(initialDocument);
        setIsDbAvailable(db !== null);

        // Always persist the migrated (canonical) document on load so legacy fields
        // (`text`, `depth`, `listItems`, `isList`, `collapsed`...) are scrubbed from
        // local storage too — otherwise stale data lingers in IndexedDB until the
        // next edit or sync rewrites it.
        await persistDocument(initialDocument, storedUserId);
      } catch {
        if (!isCancelled) {
          // A failed read is not an empty document. Do not write defaults over it.
          ownerUserIdRef.current = storedUserId;
          setOwnerUserId(storedUserId);
          setIsDbAvailable(false);
        }
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    };

    void loadApp();
    return () => { isCancelled = true; };
  }, [persistDocument, setDocumentState]);

  const updateDocument = useCallback(
    (updatedDocument: AppDocument, isUserAction = true) => {
      const currentDocument = docRef.current;
      if (!currentDocument) return;
      // This is also an in-memory revision guard. Increment for UI-only persisted changes too
      // so an in-flight sync can never replace a newer local state snapshot.
      const nextVersion =
        currentDocument.syncMetadata.documentVersion + 1;

      const finalDocument: AppDocument = {
        ...updatedDocument,
        updatedAt: isUserAction ? new Date().toISOString() : updatedDocument.updatedAt,
        syncMetadata: {
          ...updatedDocument.syncMetadata,
          isDirty: isUserAction || currentDocument.syncMetadata.isDirty ||
            !documentsHaveSameContent(currentDocument, updatedDocument),
          documentVersion: nextVersion,
        },
      };

      setDocumentState(finalDocument);
      void persistDocument(finalDocument, ownerUserIdRef.current);
    },
    [persistDocument, setDocumentState]
  );

  const getCurrentDocument = useCallback(() => docRef.current, []);
  const getDocumentOwner = useCallback(() => ownerUserIdRef.current, []);

  const applySyncResult = useCallback(
    async (
      userId: string,
      syncStartDocument: AppDocument,
      syncedDocument: AppDocument,
      remoteFileId: string,
      isSyncBaseCurrent: boolean
    ): Promise<void> => {
      const ownerUserId = ownerUserIdRef.current;
      if (ownerUserId !== null && ownerUserId !== userId) {
        throw new Error('The active document owner changed during sync.');
      }

      const syncBase: AppDocument = {
        ...syncedDocument,
        syncMetadata: { ...syncedDocument.syncMetadata, remoteFileId },
      };
      const documentWithLatestEdits = (latestDocument: AppDocument): AppDocument => {
        if (latestDocument === syncStartDocument) return syncedDocument;

        // The sync result may have a freshly generated timestamp even though
        // these edits were made after the snapshot that went up to Drive.
        const merged = mergeDocuments(syncStartDocument, latestDocument, syncedDocument, {
          preferLocalOnConflict: true,
        });
        return {
          ...merged,
          syncMetadata: {
            ...syncedDocument.syncMetadata,
            documentVersion: merged.syncMetadata.documentVersion,
            isDirty: !documentsHaveSameContent(merged, syncedDocument),
          },
        };
      };
      const saveSnapshot = async (document: AppDocument) => {
        const saved = await dbStorage.saveUserSyncSnapshot(userId, document, syncBase);
        if (!saved) {
          setIsDbAvailable(false);
          throw new Error(LOCAL_SYNC_WRITE_ERROR);
        }

        persistedDocumentRef.current = document;
        setIsDbAvailable(true);
      };

      if (ownerUserId === null) {
        // Keep guest ownership until adoption is durable, including edits made
        // during the write. A busy guest can retry without losing their local copy.
        for (let attempt = 0; attempt < MAX_ADOPTION_ATTEMPTS; attempt += 1) {
          const guestDocument = docRef.current;
          if (!guestDocument) break;
          const adoptedDocument = documentWithLatestEdits(guestDocument);
          await saveSnapshot(adoptedDocument);
          if (docRef.current !== guestDocument) continue;

          if (!setStoredActiveUserId(userId)) {
            throw new Error('The active Google account could not be saved in this browser. Your guest document was kept.');
          }
          ownerUserIdRef.current = userId;
          setOwnerUserId(userId);
          setDocumentState(adoptedDocument);
          updateActiveListId(adoptedDocument.activeListId);
          const cleanupResults = await Promise.all([
            dbStorage.deleteDocumentByKey(GUEST_DOC_ID_KEY),
            dbStorage.deleteLegacyDocument(),
          ]);
          if (cleanupResults.some((deleted) => !deleted)) {
            throw new Error('Google Drive is connected, but the old guest copy could not be removed from IndexedDB.');
          }
          return;
        }
        throw new Error('The guest document changed during sign-in. Finish editing, then retry Google Drive.');
      }

      const latestDocument = docRef.current;
      if (!latestDocument) throw new Error('The local document is unavailable. Reload the app before syncing.');

      const canSkipLocalWrite =
        isSyncBaseCurrent && persistedDocumentRef.current === latestDocument &&
        !latestDocument.syncMetadata.isDirty &&
        latestDocument.syncMetadata.remoteRevision === syncedDocument.syncMetadata.remoteRevision &&
        documentsHaveSameContent(latestDocument, syncedDocument);
      if (canSkipLocalWrite) return;

      const nextDocument = documentWithLatestEdits(latestDocument);
      // Make merged content available while the transaction runs, but keep the
      // last durable sync metadata until both the document and base are committed.
      const pendingDocument: AppDocument = {
        ...nextDocument,
        syncMetadata: {
          ...nextDocument.syncMetadata,
          lastSyncedAt: latestDocument.syncMetadata.lastSyncedAt,
          remoteRevision: latestDocument.syncMetadata.remoteRevision,
        },
      };
      setDocumentState(pendingDocument);
      await saveSnapshot(nextDocument);
      if (docRef.current === pendingDocument) setDocumentState(nextDocument);
    },
    [setDocumentState, updateActiveListId]
  );

  const resetAfterLogout = useCallback(async (userId: string, syncedDocument: AppDocument) => {
    const emptyGuestDocument = createEmptyDocument();
    const syncBase = await dbStorage.loadSyncBase(userId);
    if (!syncBase) return false;
    const canReset = () => ownerUserIdRef.current === userId && docRef.current === syncedDocument;
    const didReset = await dbStorage.resetAccountDocuments(userId, emptyGuestDocument, canReset);
    if (!didReset) {
      if (canReset()) setIsDbAvailable(false);
      return false;
    }

    if (!canReset() || !setStoredActiveUserId(null)) {
      // An edit can arrive between the last transaction request and commit.
      // Its normal write is queued after the reset; restore the merge base too.
      const latestDocument = docRef.current;
      if (latestDocument) {
        const saved = await dbStorage.saveUserSyncSnapshot(userId, latestDocument, syncBase);
        if (!saved) setIsDbAvailable(false);
      }
      return false;
    }

    ownerUserIdRef.current = null;
    setOwnerUserId(null);
    persistedDocumentRef.current = emptyGuestDocument;
    setDocumentState(emptyGuestDocument);
    updateActiveListId('');
    setIsDbAvailable(true);
    return true;
  }, [setDocumentState, updateActiveListId]);

  return {
    doc,
    activeListId,
    ownerUserId,
    isLoading,
    isDbAvailable,
    setActiveListId: updateActiveListId,
    updateDocument,
    getCurrentDocument,
    getDocumentOwner,
    applySyncResult,
    resetAfterLogout,
  };
};
