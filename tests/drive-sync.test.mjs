import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let server;
let syncAgainstRemote;
let mergeDocuments;
let documentsHaveSameContent;
let migrateDocument;
let createGoogleApiService;
let createGoogleDriveSyncService;
let createGoogleAuthSession;
let loadRememberedDriveUser;
let saveRememberedDriveUser;

before(async () => {
  // Use the app's existing TypeScript transformer and Node's built-in test runner.
  server = await createServer({ configFile: false, server: { middlewareMode: true, ws: false } });
  ({ syncAgainstRemote } = await server.ssrLoadModule('/src/sync/syncAgainstRemote.ts'));
  ({ mergeDocuments, documentsHaveSameContent } = await server.ssrLoadModule('/src/sync/documentMerge.ts'));
  ({ migrateDocument } = await server.ssrLoadModule('/src/utils/documentUtils.ts'));
  ({ createGoogleApiService } = await server.ssrLoadModule('/src/api/googleApiService.ts'));
  ({ createGoogleDriveSyncService } = await server.ssrLoadModule('/src/googleDriveSync.ts'));
  ({
    createGoogleAuthSession,
    loadRememberedDriveUser,
    saveRememberedDriveUser,
  } = await server.ssrLoadModule('/src/auth/googleAuth.ts'));
});

after(async () => server?.close());

const list = (id, title = id) => ({ id, title, color: 'gray', categories: [] });
const document = (lists = [list('shared')]) => ({
  version: 1,
  documentId: 'textbook',
  updatedAt: '2026-01-02T00:00:00Z',
  lists,
  syncMetadata: {
    lastSyncedAt: '2026-01-02T00:00:00Z',
    remoteRevision: '1',
    isDirty: false,
    documentVersion: 1,
  },
});
const base = () => ({
  ...document(),
  syncMetadata: { ...document().syncMetadata, remoteFileId: 'primary' },
});
const file = (version = '1', id = 'primary') => ({
  id,
  version,
  modifiedTime: '2026-01-02T00:00:00Z',
});

const mockDrive = ({ files = [file()], remote = new Map([['primary', document()]]) } = {}) => {
  const calls = [];
  const uploads = [];
  const service = {
    async findFiles() {
      calls.push('list');
      return files;
    },
    async getFileMetadata(id) {
      calls.push(`metadata:${id}`);
      return files.find((candidate) => candidate.id === id);
    },
    async downloadFile(id) {
      calls.push(`download:${id}`);
      assert.ok(remote.has(id), `Missing remote fixture for ${id}`);
      return remote.get(id);
    },
    async uploadFile(snapshot, id) {
      calls.push(`upload:${id}`);
      uploads.push(snapshot);
      return file('3', id ?? 'primary');
    },
  };
  return { calls, uploads, service };
};

test('a confirmed unchanged file is metadata-only, regardless of local sync metadata', async () => {
  const { calls, service } = mockDrive();
  const local = document();
  local.syncMetadata = { lastSyncedAt: null, documentVersion: 23, remoteRevision: '0', isDirty: true };
  const result = await syncAgainstRemote(service, local, base());

  assert.deepEqual(calls, ['list']);
  assert.equal(result.isSyncBaseCurrent, true);
  assert.equal(result.syncedDocument.syncMetadata.isDirty, false);
  assert.equal(result.syncedDocument.syncMetadata.remoteRevision, '1');
});

test('local edits reuse the base and verify the Drive version before uploading', async () => {
  const { calls, uploads, service } = mockDrive();
  const local = document([list('shared', 'Local edit')]);
  const result = await syncAgainstRemote(service, local, base());

  assert.deepEqual(calls, ['list', 'metadata:primary', 'upload:primary']);
  assert.deepEqual(uploads[0].lists, local.lists);
  assert.equal(uploads[0].syncMetadata.remoteFileId, undefined);
  assert.equal(result.syncedDocument.syncMetadata.remoteRevision, '3');
});

const nestedTaskDocument = () => {
  const category = {
    id: 'category', title: 'Category', collapsed: false, showCheckboxes: true,
    sortCheckedToBottom: false, items: [], subcategories: [], depth: 1,
  };
  category.subcategories.push({
    ...category, id: 'nested', title: 'Nested', depth: 2, subcategories: [],
    items: [{ id: 'task', title: 'Task', description: 'Note', completed: true, starred: true }],
  });
  return document([{ ...list('shared'), categories: [category] }, list('second')]);
};

test('legacy navigation is ignored on download and in cached comparisons; only later edits upload', async (t) => {
  const local = nestedTaskDocument();
  const legacyRemote = { ...local, activeListId: 'second' };
  const legacyBase = {
    ...local, activeListId: 'shared',
    syncMetadata: { ...local.syncMetadata, remoteFileId: 'primary' },
  };
  assert.equal(documentsHaveSameContent(legacyRemote, legacyBase), true);

  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    const request = new URL(url);
    if (request.searchParams.get('alt') === 'media') return Response.json(legacyRemote);
    return Response.json(request.pathname.endsWith('/files') ? { files: [file()] } : file());
  });
  const drive = createGoogleDriveSyncService(createGoogleApiService({
    getAccessToken: () => 'valid',
    onUnauthorized: () => assert.fail('Unexpected authorization error'),
  }));
  const result = await syncAgainstRemote(drive, local, null);
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.ok(fetchMock.mock.calls.every(({ arguments: [, init] }) => (init.method ?? 'GET') === 'GET'));
  assert.equal(Object.hasOwn(result.syncedDocument, 'activeListId'), false);
  assert.deepEqual(result.syncedDocument.lists, local.lists);
  assert.equal(result.syncedDocument.documentId, local.documentId);

  const { service, calls, uploads } = mockDrive();
  await syncAgainstRemote(service, local, legacyBase);
  assert.deepEqual(calls, ['list']);

  // Even the first-upload path strips legacy navigation if given an old snapshot.
  const newDrive = mockDrive({ files: [] });
  await syncAgainstRemote(newDrive.service, legacyRemote, null);
  assert.equal(Object.hasOwn(newDrive.uploads[0], 'activeListId'), false);
  assert.deepEqual(newDrive.uploads[0].lists, local.lists);

  const edited = structuredClone(local);
  edited.lists[0].categories[0].subcategories[0].items[0].completed = false;
  await syncAgainstRemote(service, edited, legacyBase);
  assert.deepEqual(calls.slice(1), ['list', 'metadata:primary', 'upload:primary']);
  assert.equal(Object.hasOwn(uploads[0], 'activeListId'), false);
  assert.deepEqual(uploads[0].lists, edited.lists);
});

test('normalizing legacy navigation preserves the timestamp, identity and dirty revision', () => {
  const document = nestedTaskDocument();
  document.syncMetadata = { ...document.syncMetadata, documentVersion: 23, isDirty: true };
  const legacy = { ...document, activeListId: 'second' };
  assert.deepEqual(migrateDocument(legacy), document);
  assert.equal(legacy.activeListId, 'second');
});

test('concurrent changes to a nested task preserve both the checked and starred edits', () => {
  const original = nestedTaskDocument();
  const local = structuredClone(original);
  const remote = structuredClone(original);
  const task = (document) => document.lists[0].categories[0].subcategories[0].items[0];
  task(local).completed = false;
  task(remote).starred = false;

  assert.deepEqual(task(mergeDocuments(original, local, remote)), {
    ...task(original), completed: false, starred: false,
  });
});

test('remote-only edits apply without upload, including reordering with clock skew', async () => {
  const original = base();
  original.lists.push(list('second'));
  const remoteDoc = { ...original, updatedAt: '2026-01-01T00:00:00Z' };
  remoteDoc.lists = [list('second'), list('shared')];
  const { calls, service } = mockDrive({
    files: [file('2')],
    remote: new Map([['primary', remoteDoc]]),
  });
  const result = await syncAgainstRemote(service, original, original);

  assert.deepEqual(calls, ['list', 'download:primary', 'metadata:primary']);
  assert.deepEqual(result.syncedDocument.lists, remoteDoc.lists);
  assert.equal(result.syncedDocument.syncMetadata.remoteRevision, '2');
});

test('three-way merge preserves edits and deletions from both devices', async () => {
  const original = base();
  original.lists.push(list('deleted-locally'), list('deleted-remotely'));
  const local = document([list('shared', 'Local edit'), list('deleted-remotely')]);
  const remoteDoc = document([list('shared'), list('deleted-locally'), list('added-remotely')]);
  const { calls, service } = mockDrive({
    files: [file('2')],
    remote: new Map([['primary', remoteDoc]]),
  });
  const result = await syncAgainstRemote(service, local, original);

  assert.deepEqual(calls, ['list', 'download:primary', 'metadata:primary', 'upload:primary']);
  assert.deepEqual(result.syncedDocument.lists, [list('shared', 'Local edit'), list('added-remotely')]);
});

test('an edit made during sync wins over a conflicting result with a newer generated timestamp', () => {
  const latestLocal = document([list('shared', 'Edited while syncing')]);
  const synced = {
    ...document([list('shared', 'Concurrent remote edit'), list('remote addition')]),
    updatedAt: '2026-01-03T00:00:00Z',
  };
  const rebased = mergeDocuments(base(), latestLocal, synced, { preferLocalOnConflict: true });

  assert.deepEqual(rebased.lists, [list('shared', 'Edited while syncing'), list('remote addition')]);
});

test('a replacement file with the same version is downloaded and unrelated content is kept', async () => {
  const replacement = { ...document([list('replacement')]), documentId: 'replacement-document' };
  const { calls, service } = mockDrive({
    files: [file('1', 'replacement')],
    remote: new Map([['replacement', replacement]]),
  });
  const result = await syncAgainstRemote(service, document(), base());

  assert.deepEqual(calls, ['list', 'download:replacement', 'metadata:replacement', 'upload:replacement']);
  assert.deepEqual(result.syncedDocument.lists.map(({ id }) => id).sort(), ['replacement', 'shared']);
  assert.equal(result.remoteFileId, 'replacement');
});

test('missing, pre-upgrade, malformed and noncanonical bases cannot skip downloads', async () => {
  const invalid = { ...base(), lists: [null] };
  const legacy = { ...base(), lists: [{ id: 'shared', title: 'shared', categories: [] }] };
  for (const cachedBase of [null, document(), invalid, legacy]) {
    const { calls, service } = mockDrive();
    const result = await syncAgainstRemote(service, document(), cachedBase);

    assert.deepEqual(calls, ['list', 'download:primary', 'metadata:primary']);
    assert.equal(result.isSyncBaseCurrent, false);
  }
});

test('duplicate files are downloaded and folded into the primary without deletion', async () => {
  const { calls, service } = mockDrive({
    files: [file(), file('1', 'duplicate')],
    remote: new Map([
      ['primary', document()],
      ['duplicate', document([list('duplicate')])],
    ]),
  });
  const result = await syncAgainstRemote(service, document(), base());

  assert.deepEqual(calls, ['list', 'download:primary', 'download:duplicate', 'list', 'upload:primary']);
  assert.deepEqual(result.syncedDocument.lists.map(({ id }) => id).sort(), ['duplicate', 'shared']);
});

test('changing Drive versions force re-reads and cannot cause an unchecked upload', async () => {
  const { calls, service } = mockDrive();
  service.getFileMetadata = async () => {
    calls.push('metadata:changed');
    return file('2');
  };

  await assert.rejects(syncAgainstRemote(service, document([list('local')]), base()), /changed repeatedly/);
  assert.deepEqual(calls, ['list', 'metadata:changed', 'list', 'metadata:changed', 'list', 'metadata:changed']);
});

test('legacy remote content is rewritten, but malformed JSON is never uploaded over', async (t) => {
  const legacy = document([{ id: 'shared', title: 'shared', categories: [] }]);
  const { calls, service } = mockDrive({ remote: new Map([['primary', legacy]]) });
  const result = await syncAgainstRemote(service, document(), null);
  assert.equal(result.syncedDocument.lists[0].color, 'gray');
  assert.deepEqual(calls, ['list', 'download:primary', 'metadata:primary', 'upload:primary']);

  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).searchParams.get('alt') === 'media') return new Response('invalid json');
    return Response.json({ files: [file()] });
  });
  const drive = createGoogleDriveSyncService(createGoogleApiService({
    getAccessToken: () => 'valid',
    onUnauthorized: () => assert.fail('Invalid JSON is not an authorization error'),
  }));
  await assert.rejects(syncAgainstRemote(drive, document(), null), /invalid or corrupted/);
  assert.equal(fetchMock.mock.callCount(), 2);
});

const setBrowserGlobal = (t, key, value) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
};

const memoryStorage = () => {
  const entries = new Map();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
};

test('OAuth selects the first account, hints with email on reconnect, and reuses a valid token', async (t) => {
  setBrowserGlobal(t, 'sessionStorage', memoryStorage());
  setBrowserGlobal(t, 'localStorage', memoryStorage());
  const requests = [];
  setBrowserGlobal(t, 'window', {
    google: { accounts: { oauth2: {
      initTokenClient: (config) => ({
        requestAccessToken: () => {
          requests.push(config);
          config.callback({ access_token: `token-${requests.length}`, expires_in: 3600 });
        },
      }),
    } } },
  });
  const auth = createGoogleAuthSession('test-client');

  await auth.requestAccess();
  assert.equal(requests[0].prompt, 'select_account');
  assert.equal(requests[0].login_hint, undefined);
  assert.equal(createGoogleAuthSession('test-client').getAccessToken(), 'token-1');
  assert.equal(JSON.parse(localStorage.getItem('textbook_google_authorization')).accessToken, 'token-1');

  await auth.requestAccess('owner@example.com');
  assert.equal(requests.length, 1);
  auth.clearAccessToken();
  await auth.requestAccess('owner@example.com');
  assert.equal(requests[1].prompt, '');
  assert.equal(requests[1].login_hint, 'owner@example.com');
  auth.invalidateAccessToken('token-1');
  assert.equal(auth.getAccessToken(), 'token-2');
});

test('persistent authorization survives sessions, expires, and follows another window', (t) => {
  const storage = memoryStorage();
  const sessionStorage = memoryStorage();
  setBrowserGlobal(t, 'localStorage', storage);
  setBrowserGlobal(t, 'sessionStorage', sessionStorage);
  const tokenKey = 'textbook_google_authorization';
  const first = createGoogleAuthSession('test-client');
  assert.equal(first.getAccessToken(), null);

  storage.setItem(tokenKey, JSON.stringify({
    clientId: 'test-client', accessToken: 'valid', expiresAt: Date.now() + 3_600_000,
  }));
  assert.equal(first.getAccessToken(), 'valid');
  const second = createGoogleAuthSession('test-client');
  assert.equal(second.getAccessToken(), 'valid');
  first.invalidateAccessToken('older-token');
  assert.equal(second.getAccessToken(), 'valid');

  storage.setItem(tokenKey, JSON.stringify({
    clientId: 'test-client', accessToken: 'newer', expiresAt: Date.now() + 3_600_000,
  }));
  first.invalidateAccessToken('valid');
  assert.equal(first.getAccessToken(), 'newer');
  second.clearAccessToken();
  assert.equal(first.getAccessToken(), null);

  storage.setItem(tokenKey, '{malformed');
  assert.equal(first.getAccessToken(), null);
  assert.equal(storage.getItem(tokenKey), null);
  storage.setItem(tokenKey, JSON.stringify({
    clientId: 'test-client', accessToken: 'expired', expiresAt: Date.now() - 10,
  }));
  assert.equal(first.getAccessToken(), null);
  storage.setItem(tokenKey, JSON.stringify({
    clientId: 'different-client', accessToken: 'foreign', expiresAt: Date.now() + 3_600_000,
  }));
  assert.equal(first.getAccessToken(), null);
});

test('remembered accounts are restored only for the matching owner', (t) => {
  const storage = memoryStorage();
  setBrowserGlobal(t, 'localStorage', storage);
  const user = { id: 'permission-id', emailAddress: 'owner@example.com', displayName: 'Owner' };
  saveRememberedDriveUser(user);
  assert.deepEqual(loadRememberedDriveUser(user.id), user);
  assert.equal(loadRememberedDriveUser('other-account'), null);
  storage.setItem('textbook_google_user', '{malformed');
  assert.equal(loadRememberedDriveUser(user.id), null);
  saveRememberedDriveUser(null);
  assert.equal(storage.getItem('textbook_google_user'), null);
});

test('401 clears the rejected stored token; permission errors leave authorization intact', async (t) => {
  const storage = memoryStorage();
  storage.setItem('textbook_google_authorization', JSON.stringify({
    clientId: 'test-client', accessToken: 'stored-token', expiresAt: Date.now() + 3_600_000,
  }));
  setBrowserGlobal(t, 'localStorage', storage);
  setBrowserGlobal(t, 'sessionStorage', memoryStorage());
  const auth = createGoogleAuthSession('test-client');
  const api = createGoogleApiService({
    getAccessToken: auth.getAccessToken,
    onUnauthorized: auth.invalidateAccessToken,
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  await assert.rejects(api.request('https://example.com'), { status: 403 });
  assert.equal(auth.getAccessToken(), 'stored-token');

  fetchMock.mock.mockImplementation(async () => new Response(null, { status: 401 }));
  await assert.rejects(api.request('https://example.com'), { status: 401 });
  assert.equal(auth.getAccessToken(), null);
  assert.equal(storage.getItem('textbook_google_authorization'), null);
  await assert.rejects(api.request('https://example.com'), { status: 401 });
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('a failed snapshot write or logout rolls back earlier requests in the same transaction', async (t) => {
  const { saveUserSyncSnapshot, resetAccountDocuments } = await server.ssrLoadModule('/src/indexedDbStorage.ts');
  const records = new Map();
  let failingKey;
  let beforeRequestSucceeds = () => {};
  const database = {
    transaction() {
      const changes = new Map();
      let isAborted = false;
      const addChange = (key, value) => {
        if (key === failingKey) throw new DOMException('Write failed', 'QuotaExceededError');
        changes.set(key, value);
        const request = {};
        queueMicrotask(() => {
          if (isAborted) return;
          beforeRequestSucceeds();
          request.onsuccess();
        });
        return request;
      };
      const transaction = {
        objectStore: () => ({
          put: (value, key) => addChange(key, value),
          delete: (key) => addChange(key, null),
        }),
        abort() {
          isAborted = true;
          transaction.onabort();
        },
      };
      setImmediate(() => {
        if (isAborted) return;
        for (const [key, value] of changes) {
          if (value) records.set(key, value);
          else records.delete(key);
        }
        transaction.oncomplete();
      });
      return transaction;
    },
  };
  setBrowserGlobal(t, 'window', {
    indexedDB: { open() {
      const request = { result: database };
      queueMicrotask(() => request.onsuccess());
      return request;
    } },
  });

  const ownerId = 'owner';
  const ownerKey = 'document:user:owner';
  const baseKey = 'sync-base:user:owner';
  const guestKey = 'document:guest';
  const original = document();
  const confirmed = base();
  assert.equal(await saveUserSyncSnapshot(ownerId, original, confirmed), true);

  failingKey = baseKey;
  assert.equal(await saveUserSyncSnapshot(ownerId, document([list('new')]), base()), false);
  assert.equal(records.get(ownerKey), original);
  assert.equal(records.get(baseKey), confirmed);

  failingKey = guestKey;
  assert.equal(await resetAccountDocuments(ownerId, document([]), () => true), false);
  assert.deepEqual([...records.keys()], [ownerKey, baseKey]);

  failingKey = undefined;
  let isUnchanged = true;
  // Simulate an edit arriving after the transaction starts but before it commits.
  beforeRequestSucceeds = () => { isUnchanged = false; };
  assert.equal(await resetAccountDocuments(ownerId, document([]), () => isUnchanged), false);
  assert.deepEqual([...records.keys()], [ownerKey, baseKey]);

  assert.equal(await resetAccountDocuments(ownerId, document([]), () => true), true);
  assert.deepEqual([...records.keys()], [guestKey]);
});
