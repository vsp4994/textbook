import { type ReactNode, useEffect } from 'react';
import { Icon } from './Icon';
import { useI18n, type TranslationKey } from '../i18n';

export type ToastSeverity = 'success' | 'error' | 'info';

export interface ToastProps {
  severity: ToastSeverity;
  message: ReactNode;
  onClose: () => void;
  duration?: number;
}

const TOAST_META: Record<ToastSeverity, { icon: string; labelKey: TranslationKey }> = {
  success: { icon: 'ri-checkbox-circle-fill', labelKey: 'toast.success' },
  error: { icon: 'ri-close-circle-fill', labelKey: 'toast.error' },
  info: { icon: 'ri-information-fill', labelKey: 'toast.info' },
};

export const Toast = ({ severity, message, onClose, duration = 7000 }: ToastProps) => {
  const { t } = useI18n();
  useEffect(() => {
    const timer = window.setTimeout(onClose, duration);
    return () => window.clearTimeout(timer);
  }, [duration, onClose]);

  const meta = TOAST_META[severity];

  return (
    <div
      className={`toast toast--${severity}`}
      role={severity === 'error' ? 'alert' : 'status'}
      aria-live="polite"
    >
      <Icon name={meta.icon} className={`toast-status-icon toast-status--${severity}`} />
      <span className="toast-sr-only">{t(meta.labelKey)}: </span>
      <div className="toast-message">{message}</div>
      <button
        type="button"
        className="toast-close"
        onClick={onClose}
        aria-label={t('toast.dismiss')}
        title={t('common.close')}
      >
        <Icon name="ri-close-line" />
      </button>
    </div>
  );
};

