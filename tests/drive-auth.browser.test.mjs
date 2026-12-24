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

// Runs in the page before TextBook starts. Only Google Identity Services and
// Drive are mocked; React, the native dialog and IndexedDB are real.
const installGoogleFixture = () => {
  const fixture = window.driveTest = { mode: 'ok', prompts: [], calls: [], modalOpenings: 0 };
  const dialog = () => document.querySelector('.sync-reconnect-dialog');
  fixture.isModalOpen = () => dialog()?.open === true;
  fixture.status = () => document.querySelector('.sync-status .status-badge')?.textContent;
  fixture.remoteLists = () => JSON.parse(sessionStorage.getItem('mock-drive-document'))?.lists.map(({ title }) => title);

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
    // Navigate without the reset query and wait for a new page context even if
    // the outgoing page already showed the expected state.
    await run(`window.beforeTestReload = true`);
    await send('Page.navigate', { url: appUrl });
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

  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://accounts.google.com/*'] });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      if (location.search === '?reset-test-session') sessionStorage.clear();
      (${installGoogleFixture})();
    `,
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
  });
});
