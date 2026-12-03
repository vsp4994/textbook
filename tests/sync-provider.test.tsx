import { type PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendApiError, getBackendSession, readDriveSnapshot } from '../src/api/backendApi';
import { startBackendLogin } from '../src/auth/backendSession';
import { saveUserDocument } from '../src/indexedDbStorage';
import type { UseDocumentReturn } from '../src/hooks/useDocument';
import { DriveSyncProvider, useDriveSync } from '../src/sync/DriveSyncContext';
import { makeDocument, revision, user } from './fixtures';

vi.mock('../src/api/backendApi', async (original) => ({
  ...await original<typeof import('../src/api/backendApi')>(),
  getBackendSession: vi.fn(), readDriveSnapshot: vi.fn(), writeDriveSnapshot: vi.fn(),
}));
vi.mock('../src/auth/backendSession', async (original) => ({
  ...await original<typeof import('../src/auth/backendSession')>(), startBackendLogin: vi.fn(),
}));
vi.mock('../src/indexedDbStorage', () => ({
  loadUserDocument: vi.fn(async () => makeDocument()),
  loadSyncBase: vi.fn(async () => makeDocument()),
  saveUserDocument: vi.fn(async () => true),
  flushStorageWrites: vi.fn(async () => undefined),
}));
const session = vi.mocked(getBackendSession);
const read = vi.mocked(readDriveSnapshot);

const setup = () => {
  let doc = makeDocument();
  const notebook: UseDocumentReturn = {
    doc, ownerUserId: user.id, activeListId: 'list', isLoading: false, isDbAvailable: true,
    getCurrentDocument: () => doc, getOwnerUserId: () => user.id,
    setActiveListId: vi.fn(), updateDocument: vi.fn(), setUserDocument: vi.fn(),
    applySyncResult: vi.fn(async () => ({ document: doc, hasPendingLocalChanges: false })),
    resetAfterLogout: vi.fn(),
  };
  const wrapper = ({ children }: PropsWithChildren) => <DriveSyncProvider document={notebook}>{children}</DriveSyncProvider>;
  return { ...renderHook(() => useDriveSync(), { wrapper }), notebook,
    setCurrent: (value: ReturnType<typeof makeDocument>) => { doc = value; } };
};

beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks(); sessionStorage.clear();
  session.mockResolvedValue({ user, googleReauthRequired: false });
  read.mockResolvedValue({ revision, documents: [{ fileId: 'file', document: makeDocument() }], needsWrite: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('automatic session and recovery', () => {
  it('restores a session and syncs without calling Connect', async () => {
    const { result } = setup();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.status).toBe('synced');
    expect(result.current.currentUser?.id).toBe(user.id);
  });
  it('retries a transient API failure without a click or online event', async () => {
    session.mockRejectedValueOnce(new BackendApiError(503, 'google_unavailable'));
    const { result } = setup();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.status).toBe('offline');
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(result.current.status).toBe('synced');
    expect(session).toHaveBeenCalledTimes(2);
  });
  it('stops automatic retries when user consent must be renewed', async () => {
    session.mockResolvedValue({ user, googleReauthRequired: true });
    const { result } = setup();
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(result.current.status).toBe('reauth-required');
    expect(session).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  });
  it('does not adopt another account merely because its cookie is now active', async () => {
    session.mockResolvedValue({ user: { ...user, id: 'different-user' }, googleReauthRequired: false });
    const { result, notebook } = setup();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.errorMessage).toBe('account_changed');
    expect(read).not.toHaveBeenCalled();
    expect(notebook.setUserDocument).not.toHaveBeenCalled();
  });
});

it('saves edits that arrive during login preparation before redirecting', async () => {
  const { result, setCurrent } = setup();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const newer = makeDocument();
  newer.syncMetadata.documentVersion += 1;
  newer.lists[0].title = 'Last-second edit';
  vi.mocked(saveUserDocument).mockImplementationOnce(async () => { setCurrent(newer); return true; });
  await act(async () => { await result.current.connect(); });
  expect(saveUserDocument).toHaveBeenCalledTimes(2);
  expect(saveUserDocument).toHaveBeenLastCalledWith(user.id, newer);
  expect(startBackendLogin).toHaveBeenCalledOnce();
});
it('does not redirect away from edits that could not be saved', async () => {
  const { result } = setup();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  vi.mocked(saveUserDocument).mockResolvedValueOnce(false);
  await act(async () => { await result.current.connect(); });
  expect(startBackendLogin).not.toHaveBeenCalled();
  expect(result.current.errorMessage).toBe('storage_unavailable');
});
