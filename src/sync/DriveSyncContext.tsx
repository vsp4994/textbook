import {
  createContext, type PropsWithChildren, useCallback, useContext, useEffect,
  useMemo, useRef, useState,
} from 'react';
import {
  BackendApiError, getBackendSession, isRetryableError, logoutBackendSession,
} from '../api/backendApi';
import { finishBackendLogin, hasPendingBackendLogin, startBackendLogin } from '../auth/backendSession';
import type { UseDocumentReturn } from '../hooks/useDocument';
import * as dbStorage from '../indexedDbStorage';
import {
  ACTIVE_USER_STORAGE_KEY, GUEST_DOC_ID_KEY, type AppDocument, type DriveUser, type SyncStatus,
} from '../types';
import { createEmptyDocument } from '../utils/documentUtils';
import { syncBackendDocument } from './backendSync';
import { mergeDocuments } from './documentMerge';

const SYNC_DEBOUNCE_MS = 1500;
const MAX_RETRY_MS = 60_000;
const REMOTE_POLL_MS = 60_000;

interface DriveSyncContextValue {
  status: SyncStatus;
  errorMessage: string | null;
  currentUser: DriveUser | null;
  isConnected: boolean;
  connect: () => Promise<boolean>;
  syncNow: () => Promise<boolean>;
  logout: () => Promise<boolean>;
}
const DriveSyncContext = createContext<DriveSyncContextValue | null>(null);
type DriveSyncProviderProps = PropsWithChildren<{ document: UseDocumentReturn }>;

export const DriveSyncProvider = ({ children, document: notebook }: DriveSyncProviderProps) => {
  const {
    doc, ownerUserId, isLoading, getCurrentDocument, getOwnerUserId,
    setUserDocument, applySyncResult, resetAfterLogout,
  } = notebook;
  const [status, setStatus] = useState<SyncStatus>('local-only');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<DriveUser | null>(null);
  const runningRef = useRef<Promise<boolean> | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncRef = useRef<(() => Promise<boolean>) | null>(null);
  const generationRef = useRef(0);
  const retryCountRef = useRef(0);
  const pausedRef = useRef(false);
  const terminalRef = useRef(false);
  const retryRef = useRef(false);

  const cancelTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  const scheduleSync = useCallback((delay: number) => {
    cancelTimer();
    timerRef.current = setTimeout(() => { void syncRef.current?.(); }, delay);
  }, [cancelTimer]);

  const performSync = useCallback(async (): Promise<boolean> => {
    const original = getCurrentDocument();
    if (!original || pausedRef.current) return false;
    const owner = getOwnerUserId();
    const generation = generationRef.current;
    const ensureCurrent = () => {
      if (generation !== generationRef.current || pausedRef.current) {
        throw new BackendApiError(409, 'operation_cancelled');
      }
    };
    retryRef.current = false;
    setErrorMessage(null);
    setStatus('syncing');
    try {
      // Passive cookie lookup works after reload and after Google's access token
      // expires. Only an explicit Connect action ever navigates to Google.
      const session = await getBackendSession();
      ensureCurrent();
      if (owner && owner !== session.user.id && !hasPendingBackendLogin()) {
        throw new BackendApiError(409, 'account_changed');
      }
      setCurrentUser(session.user);
      if (session.googleReauthRequired) throw new BackendApiError(401, 'google_reauth_required');

      const stored = await dbStorage.loadUserDocument(session.user.id);
      const base = await dbStorage.loadSyncBase(session.user.id);
      ensureCurrent();
      let local: AppDocument = original;
      if (owner === null && stored) local = mergeDocuments(null, original, stored);
      if (owner !== null && owner !== session.user.id) local = stored ?? createEmptyDocument();

      const synced = await syncBackendDocument(session.user.id, local, base, ensureCurrent);
      ensureCurrent();
      if (owner === session.user.id) {
        // The hook merges edits made during the request, then stores the notebook
        // and its acknowledged remote base in ONE IndexedDB transaction.
        await applySyncResult(session.user.id, original, synced);
      } else {
        const latestGuest = getCurrentDocument() ?? original;
        const guestChanged = owner === null && (
          latestGuest.syncMetadata.documentVersion !== original.syncMetadata.documentVersion ||
          latestGuest.updatedAt !== original.updatedAt
        );
        const adopted = guestChanged ? mergeDocuments(original, latestGuest, synced) : synced;
        const saved = await setUserDocument(session.user.id, adopted, synced);
        if (!saved) throw new BackendApiError(0, 'storage_unavailable');
        if (owner === null) {
          await dbStorage.deleteDocumentByKey(GUEST_DOC_ID_KEY);
          await dbStorage.deleteLegacyDocument();
        }
      }
      ensureCurrent();
      finishBackendLogin();
      terminalRef.current = false;
      retryCountRef.current = 0;
      setStatus(getCurrentDocument()?.syncMetadata.isDirty ? 'syncing' : 'synced');
      return true;
    } catch (error: unknown) {
      if (generation !== generationRef.current || pausedRef.current) return false;
      const code = error instanceof BackendApiError ? error.code : 'sync_failed';
      if (code === 'operation_cancelled') return false;
      if (code === 'session_required' || code === 'google_reauth_required' || code === 'account_changed') {
        terminalRef.current = true;
        if (code !== 'google_reauth_required') setCurrentUser(null);
        setStatus(owner || code !== 'session_required' ? 'reauth-required' : 'local-only');
        setErrorMessage(owner || code !== 'session_required' ? code : null);
        return false;
      }
      retryRef.current = isRetryableError(error);
      setErrorMessage(code);
      setStatus(retryRef.current ? 'offline' : 'error');
      return false;
    }
  }, [applySyncResult, getCurrentDocument, getOwnerUserId, setUserDocument]);

  const syncNow = useCallback(async (): Promise<boolean> => {
    if (pausedRef.current) return false;
    if (runningRef.current) return runningRef.current;
    cancelTimer();
    const generation = generationRef.current;
    const running = performSync().then((succeeded) => {
      if (generation !== generationRef.current || pausedRef.current) return succeeded;
      if (retryRef.current) {
        // Transient outages recover without another click, even if the browser
        // never emits an online event (for example, an API restart or timeout).
        const delay = Math.min(MAX_RETRY_MS, 2000 * 2 ** Math.min(retryCountRef.current++, 5));
        scheduleSync(delay + Math.floor(Math.random() * 500));
      } else if (succeeded && getCurrentDocument()?.syncMetadata.isDirty) {
        scheduleSync(SYNC_DEBOUNCE_MS);
      }
      return succeeded;
    }).finally(() => { if (runningRef.current === running) runningRef.current = null; });
    runningRef.current = running;
    return running;
  }, [cancelTimer, getCurrentDocument, performSync, scheduleSync]);

  useEffect(() => { syncRef.current = syncNow; }, [syncNow]);

  const connect = useCallback(async (): Promise<boolean> => {
    cancelTimer();
    pausedRef.current = true;
    generationRef.current += 1;
    setStatus('connecting');
    setErrorMessage(null);
    try {
      // A redirect destroys in-memory React state. Confirm the newest document
      // is durable before leaving the page, including edits made during a sync.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const latest = getCurrentDocument();
        const owner = getOwnerUserId();
        if (!latest) throw new BackendApiError(0, 'storage_unavailable');
        const saved = owner ? await dbStorage.saveUserDocument(owner, latest)
          : await dbStorage.saveGuestDocument(latest);
        if (!saved) throw new BackendApiError(0, 'storage_unavailable');
        await dbStorage.flushStorageWrites();
        // An edit can arrive while IndexedDB is saving. Only navigate once the
        // document we explicitly confirmed durable is still the latest one.
        if (getCurrentDocument() === latest && getOwnerUserId() === owner) {
          startBackendLogin();
          return true;
        }
      }
      throw new BackendApiError(0, 'pending_changes');
    } catch (error: unknown) {
      pausedRef.current = false;
      setStatus('error');
      setErrorMessage(error instanceof BackendApiError ? error.code : 'auth_failed');
      return false;
    }
  }, [cancelTimer, getCurrentDocument, getOwnerUserId]);

  const logout = useCallback(async (): Promise<boolean> => {
    const owner = getOwnerUserId();
    if (!owner) return true;
    // Give edits made during the previous request a chance to reach Drive.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!await syncNow()) return false;
      if (!getCurrentDocument()?.syncMetadata.isDirty) break;
    }
    if (getCurrentDocument()?.syncMetadata.isDirty) {
      setErrorMessage('pending_changes');
      return false;
    }
    pausedRef.current = true;
    generationRef.current += 1;
    cancelTimer();
    try {
      await logoutBackendSession();
      await dbStorage.flushStorageWrites();
      // Keep account-scoped local copies as recovery data. Deleting them after
      // an awaited logout could discard an edit made during that HTTP request.
      await resetAfterLogout();
      finishBackendLogin();
      setCurrentUser(null);
      terminalRef.current = false;
      setStatus('local-only');
      setErrorMessage(null);
      return true;
    } catch (error: unknown) {
      setErrorMessage(error instanceof BackendApiError ? error.code : 'sync_failed');
      setStatus('error');
      return false;
    } finally {
      pausedRef.current = false;
    }
  }, [cancelTimer, getCurrentDocument, getOwnerUserId, resetAfterLogout, syncNow]);

  useEffect(() => {
    if (isLoading) return;
    const params = new URLSearchParams(window.location.search);
    const wasCancelled = params.get('auth') === 'cancelled';
    if (wasCancelled) {
      finishBackendLogin();
      params.delete('auth');
      const query = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    }
    // Scheduling avoids synchronous state updates inside a React lifecycle effect.
    const initial = setTimeout(() => { void syncNow(); }, 0);
    const resume = () => { if (window.document.visibilityState === 'visible') void syncNow(); };
    const offline = () => { if (getOwnerUserId()) setStatus('offline'); };
    const accountChanged = (event: StorageEvent) => {
      if (event.key !== ACTIVE_USER_STORAGE_KEY || event.newValue === getOwnerUserId()) return;
      generationRef.current += 1;
      terminalRef.current = true;
      cancelTimer();
      setCurrentUser(null);
      setStatus('reauth-required');
      setErrorMessage('account_changed');
    };
    window.addEventListener('online', resume);
    window.addEventListener('offline', offline);
    window.addEventListener('focus', resume);
    window.addEventListener('storage', accountChanged);
    window.document.addEventListener('visibilitychange', resume);
    const poll = setInterval(() => {
      if (!terminalRef.current && getOwnerUserId()) resume();
    }, REMOTE_POLL_MS);
    return () => {
      generationRef.current += 1;
      clearTimeout(initial);
      clearInterval(poll);
      cancelTimer();
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', offline);
      window.removeEventListener('focus', resume);
      window.removeEventListener('storage', accountChanged);
      window.document.removeEventListener('visibilitychange', resume);
    };
  }, [cancelTimer, getOwnerUserId, isLoading, syncNow]);

  useEffect(() => {
    if (doc?.syncMetadata.isDirty && ownerUserId && !terminalRef.current && !pausedRef.current) {
      scheduleSync(SYNC_DEBOUNCE_MS);
    }
  }, [doc, ownerUserId, scheduleSync]);

  const value = useMemo<DriveSyncContextValue>(() => ({
    status, errorMessage, currentUser, isConnected: ownerUserId !== null,
    connect, syncNow, logout,
  }), [status, errorMessage, currentUser, ownerUserId, connect, syncNow, logout]);
  return <DriveSyncContext.Provider value={value}>{children}</DriveSyncContext.Provider>;
};

// Existing imports use this colocated hook; keep that public interface stable.
// eslint-disable-next-line react-refresh/only-export-components
export const useDriveSync = (): DriveSyncContextValue => {
  const context = useContext(DriveSyncContext);
  if (!context) throw new Error('useDriveSync must be used inside DriveSyncProvider.');
  return context;
};
