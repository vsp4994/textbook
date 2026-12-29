import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
/* eslint-disable react-refresh/only-export-components */
import { createGoogleApiService, GoogleApiError, GoogleNetworkError } from '../api/googleApiService';
import {
  createGoogleAuthSession,
  GOOGLE_AUTH_STORAGE_KEY,
  loadRememberedDriveUser,
  saveRememberedDriveUser,
} from '../auth/googleAuth';
import { createGoogleDriveSyncService } from '../googleDriveSync';
import * as dbStorage from '../indexedDbStorage';
import type { UseDocumentReturn } from '../hooks/useDocument';
import type { DriveUser, SyncStatus } from '../types';
import { migrateDocument } from '../utils/documentUtils';
import { mergeDocuments } from './documentMerge';
import { syncAgainstRemote } from './syncAgainstRemote';

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
const SYNC_DEBOUNCE_MS = 1500;
const MAX_LOGOUT_ATTEMPTS = 3;
const FINAL_SYNC_ERROR = 'Reconnect Google Drive and complete the final sync before signing out.';

interface DriveSyncContextValue {
  status: SyncStatus;
  errorMessage: string | null;
  currentUser: DriveUser | null;
  rememberedUser: DriveUser | null;
  hasAccount: boolean;
  getVerifiedAuthorization: (ownerId: string) => VerifiedDriveAuthorization | null;
  connect: () => Promise<boolean>;
  syncNow: () => Promise<boolean>;
  logout: () => Promise<boolean>;
}

export interface VerifiedDriveAuthorization {
  getAccessToken: () => string | null;
  invalidate: (token: string) => void;
  deadline: number;
}

const DriveSyncContext = createContext<DriveSyncContextValue | null>(null);

type DriveSyncProviderProps = PropsWithChildren<{
  document: UseDocumentReturn;
}>;

export const DriveSyncProvider = ({ children, document }: DriveSyncProviderProps) => {
  const { applySyncResult, doc, getCurrentDocument, getDocumentOwner, isLoading, ownerUserId, resetAfterLogout } = document;
  const [status, setStatus] = useState<SyncStatus>('local-only');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [verifiedUser, setVerifiedUser] = useState<{ user: DriveUser; token: string } | null>(null);
  const currentUser = verifiedUser?.user ?? null;
  const [rememberedUser, setRememberedUser] = useState<DriveUser | null>(null);
  const [authSession] = useState(() => createGoogleAuthSession(GOOGLE_CLIENT_ID));
  const [driveService] = useState(() => createGoogleDriveSyncService(createGoogleApiService({
    getAccessToken: authSession.getAccessToken,
    onUnauthorized: authSession.invalidateAccessToken,
  })));

  const syncPromiseRef = useRef<Promise<boolean> | null>(null);
  const hasStartedRef = useRef(false);
  const isConnectingRef = useRef(false);
  const isLoggingOutRef = useRef(false);
  const shouldSelectAccountRef = useRef(false);

  const requireAuthorization = useCallback((hasOwner: boolean, message: string | null = null) => {
    setVerifiedUser(null);
    setStatus(hasOwner ? 'reauth-required' : 'local-only');
    setErrorMessage(message);
  }, []);

  const performSync = useCallback(async (): Promise<boolean> => {
    const originalOwnerUserId = getDocumentOwner();
    const token = authSession.getAccessToken();
    if (!token) {
      requireAuthorization(originalOwnerUserId !== null);
      return false;
    }
    if (!navigator.onLine) {
      setStatus('offline');
      return false;
    }

    const originalDocument = getCurrentDocument();
    if (!originalDocument) {
      setStatus('error');
      setErrorMessage('The local document is unavailable. Reload the app before syncing.');
      return false;
    }

    setStatus('syncing');
    setErrorMessage(null);

    try {
      // Bind identity to the exact credential used for this request. A second
      // PWA window may change the shared token while verification is in flight.
      const authenticatedUser = await createGoogleDriveSyncService(createGoogleApiService({
        getAccessToken: () => token,
        onUnauthorized: authSession.invalidateAccessToken,
      })).getCurrentUser();
      if (originalOwnerUserId !== null && originalOwnerUserId !== authenticatedUser.id) {
        authSession.clearAccessToken();
        shouldSelectAccountRef.current = true;
        requireAuthorization(true, 'Google authorized a different account. Reconnect and select the Google account that owns this document.');
        return false;
      }
      shouldSelectAccountRef.current = false;

      // A guest may already have local data for the account they explicitly chose.
      const storedUserDocument = originalOwnerUserId === null
        ? await dbStorage.loadUserDocument(authenticatedUser.id)
        : null;
      const localDocument = storedUserDocument
        ? mergeDocuments(null, originalDocument, migrateDocument(storedUserDocument))
        : originalDocument;

      const rememberVerifiedUser = () => {
        setVerifiedUser({ user: authenticatedUser, token });
        if (authenticatedUser.emailAddress) {
          saveRememberedDriveUser(authenticatedUser);
          setRememberedUser(authenticatedUser);
        }
      };
      if (originalOwnerUserId !== null) rememberVerifiedUser();

      const syncBase = await dbStorage.loadSyncBase(authenticatedUser.id);
      const result = await syncAgainstRemote(driveService, localDocument, syncBase);
      try {
        await applySyncResult(
          authenticatedUser.id,
          originalDocument,
          result.syncedDocument,
          result.remoteFileId,
          result.isSyncBaseCurrent
        );
      } finally {
        if (originalOwnerUserId === null && getDocumentOwner() === authenticatedUser.id) {
          rememberVerifiedUser();
        }
      }

      setStatus(getCurrentDocument()?.syncMetadata.isDirty ? 'syncing' : 'synced');
      return true;
    } catch (error: unknown) {
      if (error instanceof GoogleApiError && error.status === 401) {
        requireAuthorization(getDocumentOwner() !== null, 'Google authorization is required.');
        return false;
      }

      if (error instanceof GoogleNetworkError) {
        setErrorMessage(error.message);
        setStatus('offline');
        return false;
      }

      setErrorMessage(error instanceof GoogleApiError && error.status === 403
        ? 'Google Drive denied access. Check this account’s Drive permissions and try again.'
        : error instanceof Error ? error.message : 'Google Drive sync failed.');
      setStatus('error');
      return false;
    }
  }, [applySyncResult, authSession, driveService, getCurrentDocument, getDocumentOwner, requireAuthorization]);

  const runSync = useCallback(async (): Promise<boolean> => {
    if (syncPromiseRef.current) return syncPromiseRef.current;

    const syncPromise = performSync().finally(() => {
      syncPromiseRef.current = null;
    });

    syncPromiseRef.current = syncPromise;
    return syncPromise;
  }, [performSync]);

  const syncNow = useCallback(async (): Promise<boolean> => {
    if (isConnectingRef.current || isLoggingOutRef.current) return false;
    return runSync();
  }, [runSync]);

  const connect = useCallback(async (): Promise<boolean> => {
    if (isConnectingRef.current || isLoggingOutRef.current || isLoading) return false;
    if (syncPromiseRef.current) return syncPromiseRef.current;
    if (!getCurrentDocument()) {
      setStatus('error');
      setErrorMessage('The local document is unavailable. Reload the app before syncing.');
      return false;
    }

    const owner = getDocumentOwner();
    isConnectingRef.current = true;
    setErrorMessage(null);
    setStatus('connecting');

    try {
      const account = rememberedUser?.id === owner
        ? rememberedUser
        : owner && loadRememberedDriveUser(owner);
      // GIS must be invoked synchronously from the click, before awaiting other work.
      const emailAddress = !shouldSelectAccountRef.current && account ? account.emailAddress : undefined;
      await authSession.requestAccess(emailAddress);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Google authorization failed.';
      requireAuthorization(owner !== null, message);
      return false;
    } finally {
      isConnectingRef.current = false;
    }
    return runSync();
  }, [authSession, getCurrentDocument, getDocumentOwner, isLoading, rememberedUser, requireAuthorization, runSync]);

  const logout = useCallback(async (): Promise<boolean> => {
    if (isConnectingRef.current || isLoggingOutRef.current || isLoading) return false;
    const userId = getDocumentOwner();
    if (!userId) return true;

    isLoggingOutRef.current = true;
    try {
      for (let attempt = 0; attempt < MAX_LOGOUT_ATTEMPTS; attempt += 1) {
        if (!(await runSync())) break;
        const latestDocument = getCurrentDocument();
        if (!latestDocument || latestDocument.syncMetadata.isDirty) continue;

        if (!(await resetAfterLogout(userId, latestDocument))) {
          if (getCurrentDocument() !== latestDocument) continue;
          setStatus('error');
          setErrorMessage('IndexedDB could not clear the local account. Retry sync before signing out.');
          return false;
        }

        authSession.clearAccessToken();
        saveRememberedDriveUser(null);
        setRememberedUser(null);
        requireAuthorization(false);
        return true;
      }

      // Preserve reauth/offline status; if edits kept arriving, leave a retry action.
      setStatus((previous) => previous === 'syncing' || previous === 'synced' ? 'error' : previous);
      setErrorMessage(FINAL_SYNC_ERROR);
      return false;
    } catch {
      setStatus('error');
      setErrorMessage(FINAL_SYNC_ERROR);
      return false;
    } finally {
      isLoggingOutRef.current = false;
    }
  }, [authSession, getCurrentDocument, getDocumentOwner, isLoading, requireAuthorization, resetAfterLogout, runSync]);

  useEffect(() => {
    if (isLoading) return;

    const checkRemote = () => {
      if (getDocumentOwner()) void syncNow();
    };
    const handleVisibility = () => {
      if (window.document.visibilityState === 'visible') checkRemote();
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== GOOGLE_AUTH_STORAGE_KEY && event.key !== null) return;
      if (!getDocumentOwner() || isLoggingOutRef.current) return;
      if (authSession.hasValidAccessToken()) {
        checkRemote();
      } else if (!syncPromiseRef.current) {
        requireAuthorization(true);
      }
    };
    const handleOffline = () => {
      if (!getDocumentOwner() || isConnectingRef.current || isLoggingOutRef.current) return;
      if (!authSession.hasValidAccessToken()) {
        if (!syncPromiseRef.current) requireAuthorization(true);
        return;
      }

      setStatus('offline');
    };

    if (!hasStartedRef.current) {
      hasStartedRef.current = true;
      const owner = getDocumentOwner();
      if (owner) {
        // Restore the account only after the local document owner is known.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setRememberedUser(loadRememberedDriveUser(owner));
        checkRemote();
      }
    }

    window.addEventListener('online', checkRemote);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('storage', handleStorage);
    window.document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('online', checkRemote);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('storage', handleStorage);
      window.document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [authSession, getDocumentOwner, isLoading, requireAuthorization, syncNow]);

  const promptForAuthorization = useEffectEvent(() => {
    if (status !== 'reauth-required') requireAuthorization(true);
  });

  useEffect(() => {
    if (isLoading || !doc?.syncMetadata.isDirty || !ownerUserId) return;

    // Prompt on edits right away when authorization has expired. Only the
    // user's reconnect click can open the Google authorization popup.
    if (!authSession.hasValidAccessToken() &&
        !isConnectingRef.current && !isLoggingOutRef.current && !syncPromiseRef.current) {
      promptForAuthorization();
      return;
    }

    let isCancelled = false;
    const timer = setTimeout(() => {
      const syncInProgress = syncPromiseRef.current;
      if (!syncInProgress) {
        void syncNow();
        return;
      }

      void syncInProgress.then((didSync) => {
        if (didSync && !isCancelled && getCurrentDocument()?.syncMetadata.isDirty) {
          void syncNow();
        }
      });
    }, SYNC_DEBOUNCE_MS);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [authSession, doc, getCurrentDocument, isLoading, ownerUserId, syncNow]);

  const getVerifiedAuthorization = useCallback((ownerId: string): VerifiedDriveAuthorization | null => {
    if (verifiedUser?.user.id !== ownerId || isLoggingOutRef.current) return null;
    const { token } = verifiedUser;
    const getAccessToken = () =>
      !isLoggingOutRef.current && getDocumentOwner() === ownerId && authSession.getAccessToken() === token
        ? token
        : null;
    const deadline = authSession.getAccessTokenDeadline();
    if (!deadline || !getAccessToken()) return null;
    const invalidate = (rejectedToken: string) => {
      authSession.invalidateAccessToken(rejectedToken);
      setVerifiedUser((current) => current?.token === rejectedToken ? null : current);
    };
    return { getAccessToken, deadline, invalidate };
  }, [authSession, getDocumentOwner, verifiedUser]);

  const value = useMemo<DriveSyncContextValue>(
    () => ({
      status,
      errorMessage,
      currentUser,
      rememberedUser: rememberedUser?.id === ownerUserId ? rememberedUser : null,
      hasAccount: ownerUserId !== null,
      getVerifiedAuthorization,
      connect,
      syncNow,
      logout,
    }),
    [connect, currentUser, errorMessage, getVerifiedAuthorization, logout, ownerUserId, rememberedUser, status, syncNow]
  );

  return <DriveSyncContext.Provider value={value}>{children}</DriveSyncContext.Provider>;
};

export const useDriveSync = (): DriveSyncContextValue => {
  const context = useContext(DriveSyncContext);
  if (!context) throw new Error('useDriveSync must be used inside DriveSyncProvider.');
  return context;
};

/* eslint-enable react-refresh/only-export-components */
