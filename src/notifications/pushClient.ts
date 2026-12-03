import {
  BackendApiError, getPushPublicKey, removePushSubscription, savePushSubscription,
  type ReminderSettings,
} from '../api/backendApi';

const DEVICE_SETTINGS_KEY = 'textbook_push_device';
export interface DeviceReminder extends ReminderSettings { id: string; userId: string }

export const supportsPush = (): boolean => window.isSecureContext &&
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export const readDeviceReminder = (userId: string): DeviceReminder | null => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DEVICE_SETTINGS_KEY) ?? 'null');
    if (typeof value !== 'object' || value === null ||
        !('userId' in value) || value.userId !== userId ||
        !('id' in value) || typeof value.id !== 'string' ||
        !('timezone' in value) || typeof value.timezone !== 'string' ||
        !('hour' in value) || typeof value.hour !== 'number' || !Number.isInteger(value.hour) ||
        value.hour < 0 || value.hour > 23 ||
        !('minute' in value) || typeof value.minute !== 'number' || !Number.isInteger(value.minute) ||
        value.minute < 0 || value.minute > 59) return null;
    return { userId, id: value.id, timezone: value.timezone, hour: value.hour, minute: value.minute };
  } catch {
    return null;
  }
};

const rememberDevice = (value: DeviceReminder): void => {
  // This contains only settings and a registration ID, never a push endpoint,
  // browser cookie, Google token, or VAPID private key.
  localStorage.setItem(DEVICE_SETTINGS_KEY, JSON.stringify(value));
};

const getRegistration = async (): Promise<ServiceWorkerRegistration> => {
  const registration = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL);
  if (!registration?.active) throw new BackendApiError(0, 'service_worker_unavailable');
  return registration;
};

const decodePublicKey = (encoded: string): Uint8Array<ArrayBuffer> => {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - encoded.length % 4) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
};

export const enableDeviceReminder = async (
  userId: string, settings: ReminderSettings, ensureCurrent: () => void,
): Promise<DeviceReminder> => {
  if (!supportsPush()) throw new BackendApiError(0, 'push_unsupported');
  // Request permission before awaiting network calls, while the button's user
  // gesture is still active. Browsers can reject prompts without that gesture.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new BackendApiError(0, 'push_permission');
  ensureCurrent();
  const registration = await getRegistration();
  const publicKey = decodePublicKey(await getPushPublicKey());
  let subscription = await registration.pushManager.getSubscription();
  ensureCurrent();
  const previousDevice = readDeviceReminder(userId);
  const existingKey = subscription?.options.applicationServerKey;
  const matchesKey = existingKey && new Uint8Array(existingKey).length === publicKey.length &&
    new Uint8Array(existingKey).every((byte, index) => byte === publicKey[index]);
  if (subscription && (!previousDevice || !matchesKey)) {
    // A different account or rotated VAPID key needs a fresh browser endpoint.
    await subscription.unsubscribe();
    subscription = null;
  }
  ensureCurrent();
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: publicKey,
  });
  ensureCurrent();
  const id = await savePushSubscription(subscription.toJSON(), settings);
  ensureCurrent();
  const device = { ...settings, userId, id };
  rememberDevice(device);
  return device;
};

export const restoreDeviceReminder = async (
  userId: string, ensureCurrent: () => void,
): Promise<DeviceReminder | null> => {
  const saved = readDeviceReminder(userId);
  if (!saved || !supportsPush() || Notification.permission !== 'granted') return null;
  const registration = await getRegistration();
  const subscription = await registration.pushManager.getSubscription();
  ensureCurrent();
  if (!subscription) return null;
  // Rebind the same user's device to a renewed backend login session. Do not
  // automatically opt a different account into the previous user's reminders.
  const id = await savePushSubscription(subscription.toJSON(), saved);
  ensureCurrent();
  const device = { ...saved, id };
  rememberDevice(device);
  return device;
};

export const disableDeviceReminder = async (
  device: DeviceReminder, ensureCurrent: () => void,
): Promise<void> => {
  ensureCurrent();
  await removePushSubscription(device.id);
  ensureCurrent();
  const registration = await getRegistration();
  const subscription = await registration.pushManager.getSubscription();
  ensureCurrent();
  await subscription?.unsubscribe();
  ensureCurrent();
  localStorage.removeItem(DEVICE_SETTINGS_KEY);
};
