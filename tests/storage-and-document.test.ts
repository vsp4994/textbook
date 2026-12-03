import 'fake-indexeddb/auto';
import { IDBObjectStore } from 'fake-indexeddb';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as storage from '../src/indexedDbStorage';
import { useDocument } from '../src/hooks/useDocument';
import { ACTIVE_USER_STORAGE_KEY, STARRED_LIST_ID, STORE_NAME } from '../src/types';
import { makeDocument, user } from './fixtures';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(async () => {
  localStorage.clear();
  await storage.saveGuestDocument(makeDocument());
  await storage.saveSyncedUserDocument(user.id, makeDocument(), makeDocument());
});

describe('local persistence', () => {
  it('rolls back both notebook and base when a two-record commit aborts', async () => {
    const database = await storage.initDB();
    if (!database) throw new Error('Expected test IndexedDB');
    const updated = makeDocument();
    updated.lists[0].title = 'Changed';
    const put = IDBObjectStore.prototype.put;
    let calls = 0;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key);
      if (++calls === 2) this.transaction.abort();
      return request;
    });
    expect(await storage.saveSyncedUserDocument(user.id, updated, updated)).toBe(false);
    spy.mockRestore();
    const readDisk = (key: string) => new Promise((resolve) => {
      const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
      request.onsuccess = () => resolve(request.result);
    });
    expect(await readDisk(storage.getUserDocumentKey(user.id))).toEqual(makeDocument());
    expect(await readDisk(storage.getSyncBaseKey(user.id))).toEqual(makeDocument());
    // The still-open page keeps its newer failed-to-save values in memory.
    expect(await storage.loadUserDocument(user.id)).toEqual(updated);
  });
  it('preserves in-flight edits and the virtual Starred navigation during sync', async () => {
    localStorage.setItem(ACTIVE_USER_STORAGE_KEY, user.id);
    const { result } = renderHook(() => useDocument());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const original = result.current.getCurrentDocument();
    if (!original) throw new Error('Expected notebook');
    const local = structuredClone(original);
    local.lists[0].categories[0].items[0].description = 'Typed during upload';
    act(() => {
      result.current.setActiveListId(STARRED_LIST_ID);
      result.current.updateDocument(local);
    });
    const acknowledged = structuredClone(original);
    acknowledged.lists[0].categories[0].items[0].title = 'Remote title';
    await act(async () => { await result.current.applySyncResult(user.id, original, acknowledged); });
    expect(result.current.activeListId).toBe(STARRED_LIST_ID);
    expect(result.current.doc?.activeListId).toBe('list');
    expect(result.current.doc?.lists[0].categories[0].items[0]).toMatchObject({
      title: 'Remote title', description: 'Typed during upload',
    });
    expect(result.current.doc?.syncMetadata.isDirty).toBe(true);
    expect(await storage.loadSyncBase(user.id)).toEqual(acknowledged);
    expect(await storage.loadUserDocument(user.id)).toEqual(result.current.doc);
  });
});
