import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../components';
import { GlobalSearch, type SearchResult } from '../search';
import { useDriveSync } from '../sync/DriveSyncContext';
import { LanguageSwitcher, localizeErrorMessage, useI18n, type TranslationKey } from '../i18n';
import type { AppDocument, SyncStatus } from '../types';
import { ThemeToggle } from './ThemeToggle';
import { PublicLinks } from './PublicLinks';
import type { PublicPage } from './PublicInformationModal';

interface SyncPanelProps {
  document: AppDocument | null;
  isDbAvailable: boolean;
  isSavingSharedLink: boolean;
  onSearchNavigate: (result: SearchResult) => void;
  mobileSearchContainer: HTMLElement | null;
  onOpenPublicPage: (page: PublicPage) => void;
}

const STATUS_LABEL_KEYS: Record<SyncStatus, TranslationKey> = {
  'local-only': 'sync.localOnly',
  connecting: 'sync.connecting',
  syncing: 'sync.syncing',
  synced: 'sync.synced',
  offline: 'sync.offline',
  'reauth-required': 'sync.reconnect',
  error: 'sync.failed',
};

const STATUS_CLASS_NAMES = {
  'local-only': 'state-local-only',
  connecting: 'state-signing-in',
  syncing: 'state-syncing',
  synced: 'state-synced',
  offline: 'state-local-only',
  'reauth-required': 'state-signed-out',
  error: 'state-sync-failed',
} as const;

export const SyncPanel = ({ document, isDbAvailable, isSavingSharedLink, onSearchNavigate, mobileSearchContainer, onOpenPublicPage }: SyncPanelProps) => {
  const { t } = useI18n();
  const {
    status,
    errorMessage,
    rememberedUser,
    hasAccount,
    connect,
    syncNow,
    logout,
  } = useDriveSync();
  const [isLogoutPending, setIsLogoutPending] = useState(false);
  const reconnectDialogRef = useRef<HTMLDialogElement>(null);
  const reconnectTitleId = useId();
  const reconnectMessageId = useId();

  const isBusy = status === 'connecting' || status === 'syncing' || isLogoutPending;
  const needsReconnect = hasAccount && status === 'reauth-required';
  const shouldShowReconnectDialog = needsReconnect && !isSavingSharedLink;

  const canRetrySync =
    hasAccount && (status === 'offline' || status === 'error');

  useEffect(() => {
    const dialog = reconnectDialogRef.current;
    if (!shouldShowReconnectDialog || !dialog) return;

    // Dismissal leaves the dialog closed until authorization is required again.
    dialog.showModal();
    return () => dialog.close();
  }, [shouldShowReconnectDialog]);

  const handleConnect = () => {
    void connect();
  };

  const handleRetrySync = () => {
    void syncNow();
  };

  const handleLogout = async () => {
    setIsLogoutPending(true);
    try {
      await logout();
    } finally {
      setIsLogoutPending(false);
    }
  };

  return (
    <div className="sync-panel">
      <div className="sync-panel__account">
        <div className="sync-status" aria-live="polite">
          <img className="app-brand-icon" src={`${import.meta.env.BASE_URL}app-icon-192.png`} alt="TextBook" width="32" height="32" />
          <span className={`status-badge ${STATUS_CLASS_NAMES[status]}`}>{t(STATUS_LABEL_KEYS[status])}</span>

          {document?.syncMetadata.lastSyncedAt && (
            <span className="timestamp">
              {new Date(document.syncMetadata.lastSyncedAt).toLocaleTimeString()}
            </span>
          )}
          {rememberedUser && (
            <span className="status-badge" title={rememberedUser.emailAddress}>
              {rememberedUser.emailAddress.slice(0, 3)}
            </span>
          )}
        </div>

        <div className="sync-controls">
          {!hasAccount && (
            <button
              className="btn btn-primary"
              onClick={handleConnect}
              disabled={isBusy}
              type="button"
              title={t('sync.connectTitle')}
            >
              <Icon name="ri-plug-line" />
            </button>
          )}

          {needsReconnect && (
            <button
              className="btn btn-primary"
              onClick={handleConnect}
              disabled={isBusy}
              type="button"
              title={t('sync.reconnectDrive')}
            >
              <Icon name="ri-refresh-line" />
            </button>
          )}

          {canRetrySync && (
            <button
              className="btn btn-primary"
              onClick={handleRetrySync}
              disabled={isBusy}
              type="button"
              title={t('sync.retryTitle')}
            >
              <Icon name="ri-refresh-line" />
            </button>
          )}

          {status === 'offline' && hasAccount && (
            <span className="auto-sync-indicator">
              <Icon name="ri-cloud-off-line" />
            </span>
          )}

          {hasAccount && (
            <button
              className="btn btn-outline"
              onClick={handleLogout}
              disabled={
                isBusy ||
                status === 'offline' ||
                status === 'reauth-required' ||
                status === 'error'
              }
              type="button"
              title={t('sync.logoutTitle')}
            >
              <Icon name="ri-logout-box-line" />
            </button>
          )}
        </div>
      </div>
      <GlobalSearch document={document} onNavigate={onSearchNavigate} mobileSearchContainer={mobileSearchContainer} />

      <div className="sync-panel__preferences">
        <PublicLinks variant="header" onSelect={onOpenPublicPage} />
        <LanguageSwitcher />
        <ThemeToggle className="theme-toggle--web" />
      </div>

      {errorMessage && <div className="db-alert">{localizeErrorMessage(t, errorMessage)}</div>}

      <dialog
        ref={reconnectDialogRef}
        className="sync-reconnect-dialog"
        aria-labelledby={reconnectTitleId}
        aria-describedby={reconnectMessageId}
        onCancel={(event) => event.preventDefault()}
      >
        <div className="modal-content">
          <h3 id={reconnectTitleId}>{t('sync.reconnectDialogTitle')}</h3>
          <p id={reconnectMessageId}>{t('sync.reconnectDialogMessage')}</p>
          {errorMessage && <p role="alert">{localizeErrorMessage(t, errorMessage)}</p>}
          <div className="sync-reconnect-dialog__actions">
            <button className="btn btn-primary sync-reconnect-dialog__primary" onClick={handleConnect} disabled={isBusy} type="button">
              {t('sync.reconnectDrive')}
            </button>
            <button className="btn btn-secondary" onClick={() => reconnectDialogRef.current?.close()} type="button">
              {t('sync.continueOffline')}
            </button>
          </div>
        </div>
      </dialog>

      {!isDbAvailable && (
        <div className="db-alert">
          <Icon name="ri-alert-line" /> {t('sync.indexedDbUnavailable')}
        </div>
      )}
    </div>
  );
};
