import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../components';
import { GlobalSearch, type SearchResult } from '../search';
import { useDriveSync } from '../sync/DriveSyncContext';
import { LanguageSwitcher, localizeErrorMessage, useI18n, type TranslationKey } from '../i18n';
import type { AppDocument, SyncStatus } from '../types';
import { ThemeToggle } from './ThemeToggle';
import { PublicLinks } from './PublicLinks';
import type { PublicPage } from './PublicInformationModal';
import type { LedgerSearchOptions } from '../search/useLedgerSearch';
import { useMediaQuery, WEB_VIEW_QUERY } from '../hooks/useMediaQuery';
import { MobileSyncAccount } from './MobileSyncAccount';
import { LEDGER_HEADER_STATUS, type LedgerSyncStatus } from '../features/ledger/ledgerStatus';

interface SyncPanelProps extends LedgerSearchOptions {
  ledgerSyncStatus: LedgerSyncStatus | null;
  scopeSwitch: ReactNode;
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

export const SyncPanel = ({ document, isDbAvailable, isSavingSharedLink, onSearchNavigate, mobileSearchContainer, onOpenPublicPage, getLedgerSearchAccess, scopeSwitch, ledgerSyncStatus }: SyncPanelProps) => {
  const { t } = useI18n();
  const isWebView = useMediaQuery(WEB_VIEW_QUERY);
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
  const headerStatus = ledgerSyncStatus ? LEDGER_HEADER_STATUS[ledgerSyncStatus] : {
    status, label: STATUS_LABEL_KEYS[status],
  };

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

  const syncAlerts = (
    <>
      {errorMessage && <div className="db-alert">{localizeErrorMessage(t, errorMessage)}</div>}
      {!isDbAvailable && (
        <div className="db-alert">
          <Icon name="ri-alert-line" /> {t('sync.indexedDbUnavailable')}
        </div>
      )}
    </>
  );
  const accountContent = (
    <>
        <div className="sync-status" aria-live="polite">
          <img className="app-brand-icon" src={`${import.meta.env.BASE_URL}app-icon-192.png`} alt="TextBook" width="32" height="32" />
          <span className={`status-badge ${STATUS_CLASS_NAMES[headerStatus.status]}`}>{t(headerStatus.label)}</span>

          {!ledgerSyncStatus && document?.syncMetadata.lastSyncedAt && (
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
              {!isWebView && t('sync.connectTitle')}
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
              {!isWebView && t('sync.reconnectDrive')}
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
              {!isWebView && t('sync.retryTitle')}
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
              {!isWebView && t('sync.logoutTitle')}
            </button>
          )}
        </div>
    </>
  );

  return (
    <div className="sync-panel">
      {isWebView ? (
        <div className="sync-panel__account">
          {accountContent}
          {scopeSwitch}
        </div>
      ) : (
        <>
          <MobileSyncAccount user={rememberedUser} status={headerStatus.status} statusLabel={t(headerStatus.label)}
            onOpenPublicPage={onOpenPublicPage}>
            {accountContent}
            {syncAlerts}
          </MobileSyncAccount>
          <div className="sync-panel__scope">{scopeSwitch}</div>
        </>
      )}
      <GlobalSearch document={document} onNavigate={onSearchNavigate} mobileSearchContainer={mobileSearchContainer}
        getLedgerSearchAccess={getLedgerSearchAccess} />

      <div className="sync-panel__preferences">
        <PublicLinks variant="header" onSelect={onOpenPublicPage} />
        <LanguageSwitcher />
        <ThemeToggle className="theme-toggle--web" />
      </div>

      {isWebView && syncAlerts}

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
    </div>
  );
};
