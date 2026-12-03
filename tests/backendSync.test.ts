import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendApiError, readDriveSnapshot, writeDriveSnapshot } from '../src/api/backendApi';
import { syncBackendDocument } from '../src/sync/backendSync';
import { makeDocument, nextRevision, revision, user } from './fixtures';

vi.mock('../src/api/backendApi', async (original) => ({
  ...await original<typeof import('../src/api/backendApi')>(),
  readDriveSnapshot: vi.fn(), writeDriveSnapshot: vi.fn(),
}));
const read = vi.mocked(readDriveSnapshot);
const write = vi.mocked(writeDriveSnapshot);
const check = () => undefined;

describe('snapshot sync', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  it('uses the empty snapshot revision when creating the first notebook', async () => {
    const local = makeDocument();
    read.mockResolvedValue({ revision, documents: [], needsWrite: true });
    write.mockResolvedValue({ revision: nextRevision, document: local });
    const result = await syncBackendDocument(user.id, local, null, check);
    expect(write).toHaveBeenCalledWith(user.id, revision, expect.any(Object));
    expect(result.syncMetadata.remoteRevision).toBe(nextRevision);
    expect(result.syncMetadata.isDirty).toBe(false);
  });
  it('does not upload an unchanged adopted notebook', async () => {
    const local = makeDocument();
    read.mockResolvedValue({ revision, documents: [{ fileId: 'file', document: local }], needsWrite: false });
    await syncBackendDocument(user.id, local, local, check);
    expect(write).not.toHaveBeenCalled();
  });
  it('honors needsWrite even if content is unchanged, so backend adoption can finish', async () => {
    const local = makeDocument();
    read.mockResolvedValue({ revision, documents: [{ fileId: 'file', document: local }], needsWrite: true });
    write.mockResolvedValue({ revision: nextRevision, document: local });
    await syncBackendDocument(user.id, local, local, check);
    expect(write).toHaveBeenCalledOnce();
  });
  it('re-reads and merges both changes after a stale-revision conflict', async () => {
    const base = makeDocument();
    const local = structuredClone(base);
    local.lists[0].categories[0].items[0].title = 'Local title';
    local.updatedAt = '2026-11-29T08:01:00Z';
    const remote = structuredClone(base);
    remote.lists[0].categories[0].items[0].description = 'Remote **markdown** note';
    remote.updatedAt = '2026-11-29T08:02:00Z';
    read.mockResolvedValueOnce({ revision, documents: [{ fileId: 'file', document: base }], needsWrite: false })
      .mockResolvedValueOnce({ revision: nextRevision, documents: [{ fileId: 'file', document: remote }], needsWrite: false });
    write.mockRejectedValueOnce(new BackendApiError(409, 'revision_conflict'))
      .mockImplementationOnce(async (_userId, _revision, document) => ({ revision: 'c'.repeat(64), document }));
    const result = await syncBackendDocument(user.id, local, base, check);
    expect(read).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][1]).toBe(nextRevision);
    expect(result.lists[0].categories[0].items[0]).toMatchObject({
      title: 'Local title', description: 'Remote **markdown** note',
    });
  });
  it('does not write after the active operation/account changes during the read', async () => {
    let current = true;
    read.mockImplementation(async () => {
      current = false;
      return { revision, documents: [], needsWrite: true };
    });
    await expect(syncBackendDocument(user.id, makeDocument(), null, () => {
      if (!current) throw new BackendApiError(409, 'operation_cancelled');
    })).rejects.toMatchObject({ code: 'operation_cancelled' });
    expect(write).not.toHaveBeenCalled();
  });
});
