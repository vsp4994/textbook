import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getPushPublicKey, savePushSubscription } from '../src/api/backendApi';
import { enableDeviceReminder, restoreDeviceReminder } from '../src/notifications/pushClient';
import { user } from './fixtures';

vi.mock('../src/api/backendApi', async (original) => ({
  ...await original<typeof import('../src/api/backendApi')>(),
  getPushPublicKey: vi.fn(), savePushSubscription: vi.fn(), removePushSubscription: vi.fn(),
}));

const subscription = {
  options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
  toJSON: () => ({ endpoint: 'https://push.example/sub', keys: { auth: 'auth', p256dh: 'key' } }),
  unsubscribe: vi.fn(async () => true),
};
const manager = {
  getSubscription: vi.fn(async () => subscription), subscribe: vi.fn(async () => subscription),
};
const registration = { active: {}, pushManager: manager };
const saved = { userId: user.id, id: 'old-sub', timezone: 'Europe/Paris', hour: 8, minute: 0 };
const permission = vi.fn(async () => 'granted');

beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', {});
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: permission });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
    getRegistration: vi.fn(async () => registration),
  } });
  vi.mocked(getPushPublicKey).mockResolvedValue('AQID');
  vi.mocked(savePushSubscription).mockResolvedValue('new-sub');
});
afterEach(() => { vi.unstubAllGlobals(); });

it('re-registers the same device after a backend session changes without asking permission again', async () => {
  localStorage.setItem('textbook_push_device', JSON.stringify(saved));
  const result = await restoreDeviceReminder(user.id, () => undefined);
  expect(result?.id).toBe('new-sub');
  expect(savePushSubscription).toHaveBeenCalledOnce();
  expect(permission).not.toHaveBeenCalled();
});
it('does not silently opt another account into this device', async () => {
  localStorage.setItem('textbook_push_device', JSON.stringify(saved));
  expect(await restoreDeviceReminder('another-user', () => undefined)).toBeNull();
  expect(savePushSubscription).not.toHaveBeenCalled();
});
it('checks for an account/view change before saving the push subscription', async () => {
  await expect(enableDeviceReminder(user.id, saved, () => { throw new Error('Account changed'); }))
    .rejects.toThrow('Account changed');
  expect(permission).toHaveBeenCalledOnce();
  expect(savePushSubscription).not.toHaveBeenCalled();
});
