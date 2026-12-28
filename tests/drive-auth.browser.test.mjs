import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'vite';

const chromePath = process.env.TEXTBOOK_CHROME_BIN ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
].find(existsSync);

const waitFor = async (probe, description) => {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (await probe()) return;
    await delay(50);
  }
  assert.fail(`Timed out waiting for ${description}`);
};

const connectToTab = async (url) => {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const { id, error, result } = JSON.parse(data);
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(new Error(error.message));
    else request.resolve(result);
  });
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(new Error('Chrome disconnected'));
    pending.clear();
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
    return result.value;
  };
  return { send, run, disconnect: () => socket.close() };
};

// Runs before TextBook starts. Google services are mocked; React, the native
// dialog and IndexedDB are real.
const installGoogleFixture = () => {
  const fixture = window.driveTest = { mode: 'ok', prompts: [], calls: [], modalOpenings: 0, puts: 0 };
  const dialog = () => document.querySelector('.sync-reconnect-dialog');
  fixture.isModalOpen = () => dialog()?.open === true;
  fixture.status = () => document.querySelector('.sync-status .status-badge')?.textContent;
  fixture.remoteDocument = () => JSON.parse(sessionStorage.getItem('mock-drive-document'));
  fixture.remoteLists = () => fixture.remoteDocument()?.lists.map(({ title }) => title);
  fixture.setRemoteDocument = (document) => {
    sessionStorage.setItem('mock-drive-document', JSON.stringify(document));
    const version = Number(sessionStorage.getItem('mock-drive-version') ?? 0);
    sessionStorage.setItem('mock-drive-version', String(version + 1));
  };

  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === 'documents') fixture.puts += 1;
    return put.apply(this, args);
  };

  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    if (this === dialog()) fixture.modalOpenings += 1;
    return showModal.call(this);
  };

  const now = Date.now.bind(Date);
  fixture.expireToken = () => {
    Date.now = () => now() + 4 * 60 * 60 * 1000;
    const key = 'textbook_google_authorization';
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (stored) localStorage.setItem(key, JSON.stringify({ ...stored, expiresAt: 1 }));
  };

  let isOnline = true;
  Object.defineProperty(navigator, 'onLine', { get: () => isOnline });
  fixture.setOnline = (value) => {
    isOnline = value;
    window.dispatchEvent(new Event(value ? 'online' : 'offline'));
  };

  let visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { get: () => visibility });
  fixture.setVisibility = (value) => {
    visibility = value;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  window.google = { accounts: { oauth2: {
    initTokenClient: (config) => ({
      requestAccessToken() {
        fixture.prompts.push({ prompt: config.prompt, hint: config.login_hint ?? null });
        if (fixture.mode === 'cancel') {
          config.error_callback({ type: 'popup_closed' });
          return;
        }
        config.callback({
          access_token: fixture.mode === 'wrong-account' ? 'wrong-owner-token' : 'owner-token',
          expires_in: 3600,
        });
      },
    }),
  } } };

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (url, init) => {
    const request = new URL(url, location.href);
    if (request.hostname !== 'www.googleapis.com') return nativeFetch(url, init);

    const resource = request.pathname.split('/').at(-1);
    const method = init.method ?? 'GET';
    fixture.calls.push({ method, resource, media: request.searchParams.get('alt') === 'media' });
    if (fixture.mode === '401' || fixture.mode === '403') {
      return new Response(null, { status: Number(fixture.mode) });
    }
    if (fixture.mode === 'network-error') throw new TypeError('Failed to fetch');

    if (resource === 'about') {
      const ownerId = init.headers.get('Authorization') === 'Bearer wrong-owner-token' ? 'other' : 'owner';
      return Response.json({ user: { permissionId: ownerId, emailAddress: `${ownerId}@example.com` } });
    }

    if (resource === 'files' && method === 'GET' && fixture.fileListGate) {
      const gate = fixture.fileListGate;
      fixture.fileListGate = null;
      await gate;
    }

    const documentKey = 'mock-drive-document';
    const versionKey = 'mock-drive-version';
    const version = Number(sessionStorage.getItem(versionKey) ?? 0);
    const file = { id: 'drive-file', version: String(version), modifiedTime: '2026-01-01T00:00:00Z' };
    if (method === 'POST' || method === 'PATCH') {
      const multipart = await init.body.text();
      const content = multipart.split('Content-Type: application/json; charset=UTF-8\r\n\r\n')[2].split('\r\n--')[0];
      sessionStorage.setItem(documentKey, content);
      sessionStorage.setItem(versionKey, String(version + 1));
      return Response.json({ ...file, version: String(version + 1) });
    }
    if (resource === 'files') return Response.json({ files: version > 0 ? [file] : [] });
    if (request.searchParams.get('alt') === 'media') return new Response(sessionStorage.getItem(documentKey));
    return Response.json(file);
  };
};

test('Google Drive reconnect and authorization in Chromium', {
  skip: !chromePath && 'Chrome or Chromium is required; set TEXTBOOK_CHROME_BIN to its executable',
  timeout: 60_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'textbook-drive-auth-'));
  let server;
  let chrome;
  let browser;
  t.after(async () => {
    browser?.disconnect();
    if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
      const exited = once(chrome, 'exit');
      chrome.kill();
      await exited;
    }
    await server?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  server = await createServer({
    cacheDir: join(directory, 'vite'),
    define: { 'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify('browser-test-client') },
    server: { host: '127.0.0.1', port: 0, ws: false },
  });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const appUrl = `${origin}${server.config.base}`;

  const profile = join(directory, 'chrome');
  chrome = spawn(chromePath, [
    '--headless', '--disable-gpu', '--no-first-run', '--lang=en-US',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let chromeError;
  let chromeOutput = '';
  chrome.on('error', (error) => { chromeError = error; });
  chrome.stderr.on('data', (output) => { chromeOutput += output; });
  let tab;
  await waitFor(async () => {
    if (chromeError) throw chromeError;
    if (chrome.exitCode !== null) throw new Error(`Chrome exited: ${chromeOutput}`);
    const debugPortFile = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    const port = debugPortFile.split('\n')[0];
    if (!port) return false;
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    tab = (await response.json()).find(({ type }) => type === 'page');
    return Boolean(tab);
  }, 'Chrome DevTools');

  browser = await connectToTab(tab.webSocketDebuggerUrl);
  const { send, run } = browser;
  const wait = (expression) => waitFor(() => run(expression), expression);
  const status = (value) => wait(`window.driveTest?.status() === ${JSON.stringify(value)}`);
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const clickText = (selector, text) => run(
    `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(button => button.textContent.trim() === ${JSON.stringify(text)}).click()`
  );
  const reset = async () => {
    await send('Page.navigate', { url: 'about:blank' });
    await wait(`location.href === 'about:blank'`);
    await send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    await send('Page.navigate', { url: `${appUrl}?reset-test-session` });
    await status('Local only');
  };
  const reload = async (expectedStatus) => {
    // Drop the reset query if needed, otherwise reload the same URL. Wait for a
    // new page context even if the outgoing page showed the expected status.
    const needsCanonicalUrl = await run(`location.href !== ${JSON.stringify(appUrl)}`);
    await run(`window.beforeTestReload = true`);
    if (needsCanonicalUrl) await send('Page.navigate', { url: appUrl });
    else await send('Page.reload');
    await wait(`!window.beforeTestReload && window.driveTest?.status() === ${JSON.stringify(expectedStatus)}`);
  };
  const addNamedContainer = async (buttonLabel, title) => {
    await clickText('button', buttonLabel);
    await wait(`document.querySelector('.modal-overlay input') !== null`);
    await run(`document.querySelector('.modal-overlay input').focus()`);
    await send('Input.insertText', { text: title });
    await wait(`Array.from(document.querySelectorAll('.modal-overlay button')).some(button => button.textContent.trim() === 'Save' && !button.disabled)`);
    await clickText('.modal-overlay button', 'Save');
    await wait(`document.body.textContent.includes(${JSON.stringify(title)})`);
  };
  const addList = (title) => addNamedContainer('List', title);
  const connectFirstTime = async () => {
    await click('[title="Connect to sync data"]');
    await status('Synced');
  };
  const modal = '.sync-reconnect-dialog';
  const reconnect = () => click(`${modal}__primary`);
  const assertNoModal = async () => {
    assert.equal(await run('driveTest.isModalOpen()'), false);
    assert.equal(await run('driveTest.modalOpenings'), 0);
  };
  const storage = JSON.stringify(new URL('src/indexedDbStorage.ts', appUrl).href);
  const storedDocument = (key) => `import(${storage}).then(storage => storage.loadDocumentByKey(${JSON.stringify(key)}))`;
  const guestKey = 'document:guest';
  const ownerKey = 'document:user:owner';
  const selectList = (title) => click(`.list-sidebar__item[title="${title}"]`);
  const listSelected = (title) => wait(`document.querySelector('.list-wrapper .list-title')?.textContent === ${JSON.stringify(title)}`);
  const starredSelected = () => wait(`document.querySelector('.list-sidebar__starred')?.getAttribute('aria-current') === 'page' && Boolean(document.querySelector('.starred-list'))`);

  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://accounts.google.com/*'] });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      if (location.search === '?reset-test-session') sessionStorage.clear();
      (${installGoogleFixture})();
    `,
  });

  await t.test('fresh guest instances show onboarding or Starred, including with a legacy selection', async () => {
    await reset();
    await wait(`document.querySelector('main').textContent.includes('Every story starts with a blank page.')`);
    assert.equal(await run(`Boolean(document.querySelector('.starred-list'))`), false);

    await addList('List A');
    await listSelected('List A');
    await reload('Local only');
    await starredSelected();
    await wait(`document.querySelector('.starred-list').textContent.includes('Nothing starred yet')`);

    const canonical = await run(storedDocument(guestKey));
    assert.equal(Object.hasOwn(canonical, 'activeListId'), false);
    const legacy = { ...canonical, activeListId: canonical.lists[0].id };
    assert.equal(await run(`import(${storage}).then(storage => storage.saveDocumentByKey('${guestKey}', ${JSON.stringify(legacy)}))`), true);
    await reload('Local only');
    await starredSelected();
    assert.deepEqual(await run(storedDocument(guestKey)), canonical);
  });

  await t.test('navigation never writes or syncs; foreground and Drive results preserve the running selection', async () => {
    await reset();
    await addList('List A');
    await listSelected('List A');
    await addList('List B');
    await listSelected('List B');
    await selectList('List A');
    await listSelected('List A');
    await connectFirstTime();
    await listSelected('List A'); // Adoption keeps the guest's selection.

    await reload('Synced');
    await starredSelected();
    assert.ok(await run(`driveTest.calls.some(({ resource }) => resource === 'files')`));
    await run(`driveTest.calls.length = 0`);
    const clean = await run(storedDocument(ownerKey));
    assert.equal(clean.syncMetadata.isDirty, false);
    const putsBeforeNavigation = await run('driveTest.puts');
    await selectList('List A');
    await listSelected('List A');
    await click('.mobile-list-tab:nth-child(2)');
    await listSelected('List B');
    await click('.starred-tab');
    await starredSelected();
    await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: true, ctrlKey: true, bubbles: true }))`);
    await listSelected('List A');
    await selectList('List B');
    await listSelected('List B');
    // No lifecycle events or pending edits: even the dirty-sync debounce
    // would have elapsed if one of these navigation actions had scheduled it.
    await delay(1700);
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.deepEqual(await run('driveTest.prompts'), []);
    assert.equal(await run('driveTest.puts'), putsBeforeNavigation);
    assert.deepEqual(await run(storedDocument(ownerKey)), clean);
    await assertNoModal();

    await run(`driveTest.setVisibility('hidden')`);
    assert.deepEqual(await run('driveTest.calls'), []);
    await run(`
      driveTest.setRemoteDocument({ ...driveTest.remoteDocument(), activeListId: '${clean.lists[0].id}' });
      driveTest.fileListGate = new Promise(resolve => { driveTest.releaseFileList = resolve; });
      driveTest.setVisibility('visible');
    `);
    await wait(`driveTest.calls.some(({ resource }) => resource === 'files') && !driveTest.fileListGate`);
    await status('Syncing');
    assert.equal(await run(`document.querySelector('.list-wrapper .list-title')?.textContent`), 'List B');
    await selectList('List A');
    await listSelected('List A');
    await selectList('List B');
    await listSelected('List B');
    assert.equal(await run('driveTest.puts'), putsBeforeNavigation);
    await run(`driveTest.releaseFileList()`);
    await status('Synced');
    await listSelected('List B');
    assert.equal(await run(`driveTest.calls.some(({ method }) => method !== 'GET')`), false);

    await run(`
      const remote = driveTest.remoteDocument();
      driveTest.setRemoteDocument({ ...remote, lists: remote.lists.filter(({ title }) => title !== 'List B') });
      driveTest.setVisibility('visible');
    `);
    await wait(`!document.querySelector('.list-sidebar__item[title="List B"]')`);
    await starredSelected();
    await status('Synced');

    await selectList('List A');
    await listSelected('List A');
    await reload('Synced');
    await starredSelected();

    // Expiring credentials without a foreground event or edit must not turn a
    // list switch into a reconnect prompt.
    await run(`driveTest.calls.length = 0; driveTest.expireToken()`);
    const putsAfterReload = await run('driveTest.puts');
    await selectList('List A');
    await listSelected('List A');
    await assertNoModal();
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.deepEqual(await run('driveTest.prompts'), []);
    assert.equal(await run('driveTest.puts'), putsAfterReload);
  });

  await t.test('dirty navigation preserves pending edits, and adding lists and moving tasks still sync', async () => {
    await reset();
    const category = {
      id: 'source', title: 'Source', collapsed: false, showCheckboxes: true,
      sortCheckedToBottom: false, depth: 1, items: [], subcategories: [],
    };
    const task = { id: 'task', title: 'Test task', description: '', completed: false, starred: true };
    const emptyGuest = await run(storedDocument(guestKey));
    const guest = {
      ...emptyGuest,
      lists: [
        { id: 'list-a', title: 'List A', color: 'gray', categories: [{ ...category, items: [task] }] },
        { id: 'list-b', title: 'List B', color: 'gray', categories: [{ ...category, id: 'destination', title: 'Destination' }] },
      ],
    };
    assert.equal(await run(`import(${storage}).then(storage => storage.saveDocumentByKey('${guestKey}', ${JSON.stringify(guest)}))`), true);
    await reload('Local only');
    await starredSelected();
    await connectFirstTime();
    await starredSelected();
    const clean = await run(storedDocument(ownerKey));

    await run(`driveTest.calls.length = 0; driveTest.setOnline(false)`);
    await status('Offline');
    await click('.starred-group-header');
    await listSelected('List A');
    await click('.todo-checkbox');
    await wait(`${storedDocument(ownerKey)}.then(document => document.syncMetadata.isDirty)`);
    const dirty = await run(storedDocument(ownerKey));
    assert.equal(dirty.lists[0].categories[0].items[0].completed, true);
    assert.equal(dirty.syncMetadata.documentVersion, clean.syncMetadata.documentVersion + 1);
    assert.notEqual(dirty.updatedAt, clean.updatedAt);
    const putsAfterEdit = await run('driveTest.puts');
    await selectList('List B');
    await listSelected('List B');
    await click('.starred-tab');
    await starredSelected();
    await selectList('List A');
    await listSelected('List A');
    assert.deepEqual(await run(storedDocument(ownerKey)), dirty);
    assert.equal(await run('driveTest.puts'), putsAfterEdit);
    assert.deepEqual(await run('driveTest.calls'), []);
    await assertNoModal();

    await run(`
      driveTest.fileListGate = new Promise(resolve => { driveTest.releaseFileList = resolve; });
      driveTest.setOnline(true);
    `);
    await wait(`driveTest.calls.some(({ resource }) => resource === 'files') && !driveTest.fileListGate`);
    await status('Syncing');
    // The first upload's snapshot predates this edit. The latest content must
    // survive its response and be uploaded on the follow-up sync.
    await click('.star-icon-btn');
    await wait(`${storedDocument(ownerKey)}.then(document => !document.lists[0].categories[0].items[0].starred)`);
    await selectList('List B');
    await listSelected('List B');
    await run(`driveTest.releaseFileList()`);
    await wait(`
      (() => {
        const [item] = driveTest.remoteDocument().lists[0].categories[0].items;
        return item.completed && !item.starred && driveTest.status() === 'Synced';
      })()
    `);
    await listSelected('List B');
    const remoteAfterEdit = await run('driveTest.remoteDocument()');
    assert.equal(Object.hasOwn(remoteAfterEdit, 'activeListId'), false);

    await addList('List C');
    await listSelected('List C');
    await wait(`driveTest.remoteLists().includes('List C') && driveTest.status() === 'Synced'`);
    await listSelected('List C');

    await selectList('List A');
    await listSelected('List A');
    await click('[title="More actions"]');
    await clickText('.todo-menu.open button', 'Move to ...');
    await clickText('.move-section-header .move-section-title', 'List B');
    await clickText('.move-destination', 'Destination');
    await listSelected('List B');
    await wait(`driveTest.remoteDocument().lists.find(({ id }) => id === 'list-b').categories[0].items.some(({ id }) => id === 'task') && driveTest.status() === 'Synced'`);
    await listSelected('List B');
    assert.deepEqual(await run(`driveTest.remoteDocument().lists.find(({ id }) => id === 'list-a').categories[0].items`), []);
  });

  await t.test('guest cancellation is safe; successful login, valid startup, and routine syncs never open the modal', async () => {
    await reset();
    await assertNoModal();
    await addList('Guest edit');
    await run(`driveTest.mode = 'cancel'`);
    await click('[title="Connect to sync data"]');
    await wait(`document.querySelector('.db-alert')?.textContent === 'popup_closed'`);
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.equal(await run(`document.body.textContent.includes('Guest edit')`), true);
    await assertNoModal();

    await run(`driveTest.mode = 'ok'`);
    await connectFirstTime();
    assert.deepEqual(await run('driveTest.prompts'), [
      { prompt: 'select_account', hint: null }, { prompt: 'select_account', hint: null },
    ]);
    assert.deepEqual(await run('driveTest.remoteLists()'), ['Guest edit']);
    await assertNoModal();
    assert.equal(await run(`Boolean(JSON.parse(localStorage.getItem('textbook_google_authorization'))?.accessToken)`), true);

    await reload('Synced');
    assert.deepEqual(await run('driveTest.prompts'), []);
    await addList('Healthy edit');
    await wait(`driveTest.remoteLists()?.includes('Healthy edit') && driveTest.status() === 'Synced'`);
    await assertNoModal();

    await run(`driveTest.setOnline(false)`);
    await status('Offline');
    await assertNoModal();
    await run(`driveTest.setOnline(true)`);
    await status('Synced');
    await assertNoModal();
    assert.deepEqual(await run('driveTest.prompts'), []);
  });

  await t.test('resuming checks Drive with a valid token and opens the modal if the token expired while hidden', async () => {
    await reset();
    await connectFirstTime();
    await run(`driveTest.calls.length = 0; driveTest.setVisibility('hidden')`);
    assert.deepEqual(await run('driveTest.calls'), []);

    await run(`driveTest.setVisibility('visible')`);
    await wait(`driveTest.calls.some(({ resource }) => resource === 'files') && driveTest.status() === 'Synced'`);
    await assertNoModal();

    await run(`driveTest.calls.length = 0; driveTest.setVisibility('hidden'); driveTest.expireToken(); driveTest.setVisibility('visible')`);
    await wait('driveTest.isModalOpen()');
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.equal((await run('driveTest.prompts')).length, 1, 'Only the initial connect click opened OAuth');
  });

  await t.test('a share-target launch with a valid persisted token syncs without reconnect', async () => {
    await reset();
    await addList('Links');
    await addNamedContainer('Add New Category', 'Videos');
    await connectFirstTime();
    const sharedUrl = new URL(appUrl);
    sharedUrl.search = new URLSearchParams({
      shared_title: 'Shared video',
      shared_url: 'https://www.youtube.com/watch?v=example',
    }).toString();

    await send('Page.navigate', { url: sharedUrl.href });
    await status('Synced');
    await wait(`document.querySelector('#save-link-title')?.value === 'Shared video'`);
    await assertNoModal();
    const destination = '.save-link-destination .move-destination';
    if (!(await run(`Boolean(document.querySelector('${destination}'))`))) {
      await click('.save-link-destination .move-section-header');
    }
    await click(destination);
    await clickText('.save-link-actions button', 'Save');
    await wait(`JSON.parse(sessionStorage.getItem('mock-drive-document'))?.lists[0]?.categories[0]?.items?.some(item => item.title === 'Shared video') && driveTest.status() === 'Synced'`);
    await assertNoModal();
    assert.deepEqual(await run('driveTest.prompts'), []);
    assert.deepEqual(await run(`JSON.parse(sessionStorage.getItem('mock-drive-document')).lists[0].categories[0].items.map(item => item.title)`), ['Shared video']);
  });

  await t.test('a share launch without authorization can save locally before asking to reconnect', async () => {
    await reset();
    await addList('Links');
    await addNamedContainer('Add New Category', 'Videos');
    await connectFirstTime();
    await run('driveTest.expireToken()');

    const sharedUrl = new URL(appUrl);
    sharedUrl.search = new URLSearchParams({
      shared_title: 'Shared video',
      shared_url: 'https://www.youtube.com/watch?v=example',
    }).toString();
    await send('Page.navigate', { url: sharedUrl.href });
    await status('Reconnect');
    await wait(`document.querySelector('#save-link-title')?.value === 'Shared video'`);
    await assertNoModal();
    assert.deepEqual(await run('driveTest.prompts'), []);

    const destination = '.save-link-destination .move-destination';
    if (!(await run(`Boolean(document.querySelector('${destination}'))`))) {
      await click('.save-link-destination .move-section-header');
    }
    await click(destination);
    await clickText('.save-link-actions button', 'Save');
    await wait('driveTest.isModalOpen()');
    assert.equal(await run(`document.querySelector('#save-link-title')`), null);
    assert.equal(await run(`new URLSearchParams(location.search).has('shared_url')`), false);
    assert.deepEqual(await run('driveTest.prompts'), []);

    await reconnect();
    await status('Synced');
    const savedTasks = await run(`JSON.parse(sessionStorage.getItem('mock-drive-document')).lists[0].categories[0].items`);
    assert.deepEqual(savedTasks.map(({ title, description }) => ({ title, description })), [
      { title: 'Shared video', description: 'https://www.youtube.com/watch?v=example' },
    ]);
  });

  await t.test('expiry opens the modal on an edit and on reload; dismissal does not reopen it on further edits', async () => {
    await reset();
    await connectFirstTime();
    await run('driveTest.expireToken()');
    await addList('Pending edit');
    await wait('driveTest.isModalOpen()');
    assert.equal(await run('driveTest.modalOpenings'), 1);
    assert.equal(await run(`document.activeElement?.textContent === 'Reconnect Google Drive'`), true);
    assert.equal((await run('driveTest.prompts')).length, 1, 'Showing the modal must not start OAuth');
    assert.deepEqual(await run('driveTest.remoteLists()'), []);

    await clickText(`${modal} button`, 'Continue offline');
    await addList('Another pending edit');
    assert.equal(await run('driveTest.isModalOpen()'), false);
    assert.equal(await run('driveTest.modalOpenings'), 1);

    await reload('Reconnect');
    await wait('driveTest.isModalOpen()');
    assert.deepEqual(await run('driveTest.prompts'), []);
    assert.equal(await run(`document.querySelector('[title="owner@example.com"]') !== null`), true);

    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 5, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 5, button: 'left', clickCount: 1 });
    assert.equal(await run('driveTest.isModalOpen()'), true, 'Clicking the backdrop must not dismiss the modal');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert.equal(await run('driveTest.isModalOpen()'), true, 'Escape must not dismiss the modal');
    await reconnect();
    await status('Synced');
    assert.deepEqual(await run('driveTest.prompts'), [{ prompt: '', hint: 'owner@example.com' }]);
    assert.deepEqual((await run('driveTest.remoteLists()')).sort(), ['Another pending edit', 'Pending edit']);
    assert.equal(await run('driveTest.isModalOpen()'), false);
    assert.equal(await run('driveTest.modalOpenings'), 1);
  });

  await t.test('403 keeps the session; 401 prompts again, and the wrong account never reaches Drive files', async () => {
    await reset();
    await connectFirstTime();
    await run(`driveTest.mode = 'network-error'; driveTest.setOnline(true)`);
    await status('Offline');
    await assertNoModal();
    assert.equal(await run(`JSON.parse(localStorage.getItem('textbook_google_authorization'))?.accessToken`), 'owner-token');

    await run(`driveTest.mode = '403'; driveTest.setOnline(true)`);
    await status('Sync failed');
    await assertNoModal();
    assert.equal(await run(`JSON.parse(localStorage.getItem('textbook_google_authorization'))?.accessToken`), 'owner-token');

    await run(`driveTest.mode = '401'; driveTest.setOnline(true)`);
    await wait('driveTest.isModalOpen()');
    assert.equal(await run(`localStorage.getItem('textbook_google_authorization')`), null);
    assert.equal(await run(`localStorage.getItem('textbook_active_user_id')`), 'owner');

    await run(`driveTest.calls.length = 0; driveTest.mode = 'wrong-account'`);
    await reconnect();
    await wait(`driveTest.isModalOpen() && document.querySelector(${JSON.stringify(modal)}).textContent.includes('different account')`);
    assert.deepEqual(await run('driveTest.calls'), [{ method: 'GET', resource: 'about', media: false }]);
    assert.equal(await run(`localStorage.getItem('textbook_google_authorization')`), null);
    assert.equal(await run(`localStorage.getItem('textbook_active_user_id')`), 'owner');

    await run(`driveTest.mode = 'ok'`);
    await reconnect();
    await status('Synced');
    assert.deepEqual(await run('driveTest.prompts.slice(-2)'), [
      { prompt: '', hint: 'owner@example.com' }, { prompt: 'select_account', hint: null },
    ]);
    assert.equal(await run('driveTest.isModalOpen()'), false);
  });

  await t.test('401 during sign-out keeps the account; sign-out after reconnect clears it and leaves Drive data', async () => {
    await reset();
    await addList('Keep in Drive');
    await connectFirstTime();
    await listSelected('Keep in Drive');
    await run(`driveTest.mode = '401'`);
    await click('[title="Sign out"]');
    await wait(`driveTest.isModalOpen() && document.querySelector(${JSON.stringify(modal)}).textContent.includes('final sync')`);
    assert.equal(await run(`localStorage.getItem('textbook_active_user_id')`), 'owner');
    assert.equal(await run(`document.body.textContent.includes('Keep in Drive')`), true);

    await run(`driveTest.mode = 'ok'`);
    await reconnect();
    await status('Synced');
    await click('[title="Sign out"]');
    await status('Local only');
    assert.equal(await run('driveTest.isModalOpen()'), false);
    assert.equal(await run(`localStorage.getItem('textbook_google_authorization')`), null);
    assert.equal(await run(`localStorage.getItem('textbook_active_user_id')`), null);
    assert.equal(await run(`localStorage.getItem('textbook_google_user')`), null);
    assert.deepEqual(await run('driveTest.remoteLists()'), ['Keep in Drive']);
    await wait(`document.querySelector('main').textContent.includes('Every story starts with a blank page.')`);

    // A second account can contain a list with the same ID (e.g. a copied
    // document). The previous user's view must still be cleared.
    await run(`
      const oldRemote = driveTest.remoteDocument();
      driveTest.setRemoteDocument({
        ...oldRemote,
        documentId: 'other-document',
        lists: [{ ...oldRemote.lists[0], title: 'Other account list' }],
        activeListId: oldRemote.lists[0].id,
      });
      driveTest.mode = 'wrong-account';
    `);
    await connectFirstTime();
    assert.equal(await run(`localStorage.getItem('textbook_active_user_id')`), 'other');
    await starredSelected();
  });
});
