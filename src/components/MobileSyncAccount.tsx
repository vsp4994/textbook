import { type ReactNode, useId, useRef } from 'react';
import { useI18n } from '../i18n';
import type { DriveUser, SyncStatus } from '../types';
import { Icon } from './Icon';
import { PublicLinks } from './PublicLinks';
import type { PublicPage } from './PublicInformationModal';
import { ThemeToggle } from './ThemeToggle';
import './MobileSyncAccount.scss';

interface MobileSyncAccountProps {
  user: DriveUser | null;
  status: SyncStatus;
  statusLabel: string;
  children: ReactNode;
  onOpenPublicPage: (page: PublicPage) => void;
}

export const MobileSyncAccount = ({ user, status, statusLabel, children, onOpenPublicPage }: MobileSyncAccountProps) => {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pendingPublicPage = useRef<PublicPage | null>(null);
  const titleId = useId();
  const initials = (user?.displayName.trim() || user?.emailAddress || '')
    .split(/\s+/).slice(0, 2).map((part) => part[0] ?? '').join('').toLocaleUpperCase();

  return (
    <>
      <button ref={triggerRef} type="button" className="sync-avatar" data-sync-status={status} aria-haspopup="dialog"
        aria-label={`${t('sync.accountDetails')} — ${statusLabel}`}
        title={t('sync.accountDetails')} onClick={() => dialogRef.current?.showModal()}>
        {initials || <Icon name="ri-user-line" />}
      </button>
      <dialog ref={dialogRef} className="sync-account-dialog" aria-labelledby={titleId}
        onClose={() => {
          triggerRef.current?.focus();
          const page = pendingPublicPage.current;
          pendingPublicPage.current = null;
          if (page) onOpenPublicPage(page);
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right ||
              event.clientY < rect.top || event.clientY > rect.bottom) dialogRef.current?.close();
        }}>
        <div className="sync-account-dialog__heading">
          <h2 id={titleId}>{t('sync.accountDetails')}</h2>
          <button type="button" className="icon-btn secondary" aria-label={t('common.close')}
            onClick={() => dialogRef.current?.close()}>
            <Icon name="ri-close-line" />
          </button>
        </div>
        {user && <p className="sync-account-dialog__identity">{user.displayName}<br />{user.emailAddress}</p>}
        {children}
        <hr className="sync-account-dialog__divider" />
        <div className="tab-options-theme">
          <ThemeToggle showLabel onSelect={() => dialogRef.current?.close()} />
        </div>
        <PublicLinks variant="menu" onSelect={(page) => {
          pendingPublicPage.current = page;
          dialogRef.current?.close();
        }} />
        <p className="app-version" title={t('app.version', { version: __APP_VERSION__ })}>
          v{__APP_VERSION__}
        </p>
      </dialog>
    </>
  );
};
