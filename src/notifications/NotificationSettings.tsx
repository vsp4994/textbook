import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BackendApiError } from '../api/backendApi';
import { localizeErrorMessage, useI18n } from '../i18n';
import {
  disableDeviceReminder, enableDeviceReminder, readDeviceReminder,
  restoreDeviceReminder, supportsPush, type DeviceReminder,
} from './pushClient';
import './notifications.scss';

export const NotificationSettings = ({ userId }: { userId: string }) => {
  const { t } = useI18n();
  const [device, setDevice] = useState<DeviceReminder | null>(() => readDeviceReminder(userId));
  const [time, setTime] = useState(() => {
    const saved = readDeviceReminder(userId);
    return `${String(saved?.hour ?? 8).padStart(2, '0')}:${String(saved?.minute ?? 0).padStart(2, '0')}`;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const operationRef = useRef(false);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const reportError = (caught: unknown) => {
    setError(caught instanceof BackendApiError ? caught.code : 'push_failed');
  };

  useEffect(() => {
    const generation = ++generationRef.current;
    const ensureCurrent = () => {
      if (generation !== generationRef.current) throw new Error('Notification view changed');
    };
    const restore = () => {
      if (operationRef.current) return;
      operationRef.current = true;
      setBusy(true);
      void restoreDeviceReminder(userId, ensureCurrent).then((saved) => {
        if (generation === generationRef.current) { setDevice(saved); setError(null); }
      }).catch((caught: unknown) => {
        if (generation === generationRef.current) reportError(caught);
      }).finally(() => {
        operationRef.current = false;
        if (generation === generationRef.current) setBusy(false);
      });
    };
    const timer = setTimeout(restore, 0);
    window.addEventListener('online', restore);
    window.addEventListener('focus', restore);
    return () => {
      generationRef.current += 1;
      clearTimeout(timer);
      window.removeEventListener('online', restore);
      window.removeEventListener('focus', restore);
    };
  }, [userId]);

  const enable = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (operationRef.current) return;
    operationRef.current = true;
    const [hour, minute] = time.split(':').map(Number);
    const generation = generationRef.current;
    const ensureCurrent = () => {
      if (generation !== generationRef.current) throw new Error('Notification view changed');
    };
    setBusy(true);
    setError(null);
    try {
      const saved = await enableDeviceReminder(userId, { timezone, hour, minute }, ensureCurrent);
      setDevice(saved);
    } catch (caught: unknown) {
      if (generation === generationRef.current) reportError(caught);
    } finally {
      operationRef.current = false;
      if (generation === generationRef.current) setBusy(false);
    }
  };
  const disable = async () => {
    if (!device || operationRef.current) return;
    operationRef.current = true;
    const generation = generationRef.current;
    const ensureCurrent = () => {
      if (generation !== generationRef.current) throw new Error('Notification view changed');
    };
    setBusy(true);
    setError(null);
    try {
      await disableDeviceReminder(device, ensureCurrent);
      setDevice(null);
    } catch (caught: unknown) {
      if (generation === generationRef.current) reportError(caught);
    } finally {
      operationRef.current = false;
      if (generation === generationRef.current) setBusy(false);
    }
  };

  return (
    <details className="notification-settings">
      <summary>{t('notifications.title')}</summary>
      {!supportsPush() ? <p>{t('notifications.unsupported')}</p> : (
        <form onSubmit={(event) => { void enable(event); }}>
          <p>{t('notifications.description')}</p>
          <label>
            {t('notifications.time')}
            <input type="time" required value={time} disabled={busy}
              onChange={(event) => setTime(event.target.value)} />
          </label>
          <small>{timezone}</small>
          <div className="notification-actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {t(device ? 'notifications.save' : 'notifications.enable')}
            </button>
            {device && <button className="btn btn-outline" type="button" disabled={busy}
              onClick={() => { void disable(); }}>{t('notifications.disable')}</button>}
          </div>
          <p role="status">{device ? t('notifications.enabled') : t('notifications.disabled')}</p>
        </form>
      )}
      {error && <p className="db-alert" role="alert">{localizeErrorMessage(t, error)}</p>}
    </details>
  );
};
