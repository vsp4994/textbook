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
  const fixture = window.driveTest = {
    mode: 'ok', prompts: [], calls: [], modalOpenings: 0, puts: 0, ledgerPuts: 0, ledgerCalls: [], ledgerDbOpens: 0,
  };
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
  fixture.ledgerDocument = () => JSON.parse(sessionStorage.getItem('mock-ledger-document'));
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (name, ...args) {
    if (name === 'textbook-ledger') fixture.ledgerDbOpens += 1;
    return open.call(this, name, ...args);
  };

  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === 'documents') fixture.puts += 1;
    if (this.name === 'ledger-documents') fixture.ledgerPuts += 1;
    if (this.name === 'ledger-documents' && fixture.failLedgerPut) {
      throw new DOMException('Test quota error', 'QuotaExceededError');
    }
    return put.apply(this, args);
  };

  // Hold a committed Ledger write's completion callback to exercise pending UI
  // without changing persistence code or making an IndexedDB transaction expire.
  const transaction = IDBDatabase.prototype.transaction;
  const setComplete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete').set;
  IDBDatabase.prototype.transaction = function (...args) {
    const result = transaction.apply(this, args);
    if (this.name === 'textbook-ledger' && args[1] === 'readwrite') {
      Object.defineProperty(result, 'oncomplete', {
        set(callback) {
          setComplete.call(result, (event) => {
            const finish = () => callback?.call(result, event);
            if (fixture.ledgerSaveGate) void fixture.ledgerSaveGate.then(finish);
            else finish();
          });
        },
      });
    }
    return result;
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
    const body = method === 'POST' || method === 'PATCH' ? await init.body.text() : null;
    const isLedger = request.searchParams.get('q')?.includes("'ledger.json'") ||
      resource === 'ledger-file' || body?.includes('"name":"ledger.json"');
    if (isLedger) {
      fixture.ledgerCalls.push({ method, resource });
      if (fixture.ledgerFailure) return new Response(null, { status: 503 });
      if (fixture.ledgerGate && resource === 'files' && method === 'GET') {
        await fixture.ledgerGate;
        if (init.signal.aborted) {
          fixture.didAbortLedger = true;
          init.signal.throwIfAborted();
        }
      }
      const version = Number(sessionStorage.getItem('mock-ledger-version') ?? 0);
      const file = { id: 'ledger-file', version: String(version) };
      if (body) {
        const content = body.split('Content-Type: application/json; charset=UTF-8\r\n\r\n')[2].split('\r\n--')[0];
        sessionStorage.setItem('mock-ledger-document', content);
        sessionStorage.setItem('mock-ledger-version', String(version + 1));
        return Response.json({ ...file, version: String(version + 1) });
      }
      if (resource === 'files') return Response.json({ files: version > 0 ? [file] : [] });
      return Response.json(fixture.ledgerDocument());
    }

    fixture.calls.push({ method, resource, media: request.searchParams.get('alt') === 'media' });
    if (fixture.mode === '401' || fixture.mode === '403') {
      return new Response(null, { status: Number(fixture.mode) });
    }
    if (fixture.mode === 'network-error') throw new TypeError('Failed to fetch');

    if (resource === 'about') {
      const ownerId = init.headers.get('Authorization') === 'Bearer wrong-owner-token' ? 'other' : 'owner';
      const emailAddress = ownerId === 'owner' && sessionStorage.getItem('test-approved-google-user')
        ? 'vsp4994@gmail.com'
        : `${ownerId}@example.com`;
      return Response.json({ user: { permissionId: ownerId, emailAddress } });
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
      const content = body.split('Content-Type: application/json; charset=UTF-8\r\n\r\n')[2].split('\r\n--')[0];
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
  timeout: 120_000,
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
    define: {
      'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify('browser-test-client'),
      'import.meta.env.DEV': 'false',
    },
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
  const ledgerTitle = (title) =>
    wait(`document.querySelector('.ledger-heading h4')?.textContent === ${JSON.stringify(title)}`);
  const entryTitle = (title) =>
    wait(`document.querySelector('.ledger-entry-modal[open] h3')?.textContent === ${JSON.stringify(title)}`);
  const entryClosed = () => wait(`document.querySelector('.ledger-entry-modal') === null`);
  const status = (value) => wait(`window.driveTest?.status() === ${JSON.stringify(value)}`);
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const clickText = (selector, text) => run(
    `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(button => button.textContent.trim() === ${JSON.stringify(text)}).click()`
  );
  const openLedgerAccount = (name) => clickText('.ledger-account > span:first-child > span', name);
  const reset = async () => {
    await send('Emulation.clearDeviceMetricsOverride');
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

  await t.test('production Ledger is lazy, persists offline, and never syncs Lists', async () => {
    await reset();
    const ledgerNav = `Array.from(document.querySelectorAll('.scope-switch button')).some(button => button.textContent.trim() === 'Ledger')`;
    const openLedger = () => clickText('.scope-switch button', 'Ledger');
    const leaveLedger = () => clickText('.scope-switch button', 'Notes');
    const ledgerStatus = (text) => wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent.includes(${JSON.stringify(text)})`);
    const setMobileViewport = () => send('Emulation.setDeviceMetricsOverride', {
      width: 360, height: 640, deviceScaleFactor: 1, mobile: true,
    });
    const noLedgerWork = async () => {
      assert.equal(await run('driveTest.ledgerDbOpens'), 0);
      assert.deepEqual(await run('driveTest.ledgerCalls'), []);
    };
    const enterText = async (selector, text) => {
      await run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      await send('Input.insertText', { text });
    };
    const setField = (selector, value) => run(`
      (() => {
        const field = document.querySelector(${JSON.stringify(selector)});
        field.value = ${JSON.stringify(value)};
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })()
    `);
    const namePicker = (field) => `.ledger-dialog .ledger-dropdown:nth-of-type(${field === 'counterparty' ? 1 : 2})`;
    const addName = async (field, name) => {
      const picker = namePicker(field);
      await click(`${picker} summary`);
      await enterText(`${picker} input[type="search"]`, name);
      await clickText(`${picker} button`, '+ Add new');
    };

    assert.equal(await run(ledgerNav), false);
    await run(`location.hash = '#ledger/account/unknown'`);
    assert.equal(await run("Boolean(document.querySelector('.ledger'))"), false);
    await noLedgerWork();
    await connectFirstTime();
    assert.equal(await run(ledgerNav), false);
    await setMobileViewport();
    await wait(`Boolean(document.querySelector('.sync-avatar'))`);
    assert.equal(await run(`(() => {
      const avatar = document.querySelector('.sync-avatar');
      return getComputedStyle(avatar).borderTopWidth === '3px' &&
        getComputedStyle(avatar).borderRadius === '50%';
    })()`), true);
    await click('.sync-avatar');
    await wait(`document.querySelector('.sync-account-dialog').open`);
    assert.equal(await run(`Boolean(document.querySelector('.sync-account-dialog .sync-status'))`), true);
    assert.equal(await run(`document.querySelector('.sync-account-dialog [title="Sign out"]').textContent.trim()`), 'Sign out');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(`!document.querySelector('.sync-account-dialog').open`);
    await wait(`document.activeElement === document.querySelector('.sync-avatar')`);
    await click('.sync-avatar');
    await click('.sync-account-dialog [title="Sign out"]');
    await status('Local only');
    assert.equal(await run(`Boolean(document.querySelector('.sync-avatar .ri-user-line'))`), true);
    await click('.sync-account-dialog [title="Connect to sync data"]');
    await status('Synced');
    await click('.sync-account-dialog button[aria-label="Close"]');
    await wait(`!document.querySelector('.sync-account-dialog').open`);
    const originalTheme = await run(`document.documentElement.dataset.theme`);
    await click('.sync-avatar');
    assert.match(await run(`document.querySelector('.sync-account-dialog .app-version').textContent.trim()`), /^v\d+\.\d+\.\d+$/);
    await click('.sync-account-dialog .theme-toggle');
    await wait(`!document.querySelector('.sync-account-dialog').open`);
    assert.notEqual(await run(`document.documentElement.dataset.theme`), originalTheme);
    await click('.sync-avatar');
    await click('.sync-account-dialog .theme-toggle');
    await wait(`!document.querySelector('.sync-account-dialog').open`);
    assert.equal(await run(`document.documentElement.dataset.theme`), originalTheme);
    for (const label of ['About', 'Privacy Policy', 'Terms of Service']) {
      await click('.sync-avatar');
      await click(`.sync-account-dialog .public-links--menu button[aria-label="${label}"]`);
      await wait(`Boolean(document.querySelector('.public-information'))`);
      assert.equal(await run(`document.querySelector('.sync-account-dialog').open`), false);
      assert.equal(await run(`document.querySelector('.public-information').getAttribute('aria-label')`), label);
      await clickText('.public-information button', 'Close');
      await wait(`document.activeElement === document.querySelector('.sync-avatar')`);
    }
    await click('.tab-options-button');
    await wait(`Boolean(document.querySelector('.tab-options-menu'))`);
    assert.equal(await run(`document.querySelector('.tab-options-menu .tab-options-theme, .tab-options-menu .public-links--menu') === null`), true);
    assert.equal(await run(`document.querySelector('.tab-options-ledger') === null`), true);
    await noLedgerWork();
    await send('Emulation.clearDeviceMetricsOverride');
    await wait(`Boolean(document.querySelector('.sync-panel__account'))`);

    await reset();
    await run(`sessionStorage.setItem('test-approved-google-user', 'yes')`);
    await addList('List A');
    await addList('List B');
    await connectFirstTime();
    await wait(ledgerNav);
    await selectList('List A');
    await listSelected('List A');
    await clickText('button', 'Add New Category');
    await wait(`Boolean(document.querySelector('.modal-overlay input'))`);
    await enterText('.modal-overlay input', 'Tasks');
    await clickText('.modal-overlay button', 'Save');
    await wait(`driveTest.remoteDocument().lists.some(({ categories }) => categories.some(({ title }) => title === 'Tasks')) && driveTest.status() === 'Synced'`);
    await selectList('List B');
    await listSelected('List B');
    await noLedgerWork();
    const listsBefore = await run(storedDocument(ownerKey));
    const listWrites = await run('driveTest.puts');
    await run('driveTest.calls.length = 0');

    await setMobileViewport();
    await wait(`Boolean(document.querySelector('.sync-avatar'))`);
    assert.equal(await run(`(() => {
      const scope = document.querySelector('.scope-switch').getBoundingClientRect();
      const header = document.querySelector('.app-header').getBoundingClientRect();
      return Math.abs(scope.left + scope.width / 2 - (header.left + header.width / 2)) <= 1;
    })()`), true);
    await click('.tab-options-button');
    await wait(`Boolean(document.querySelector('.tab-options-menu'))`);
    assert.equal(await run(`document.querySelector('.tab-options-ledger') === null`), true);
    assert.equal(await run(`Array.from(document.querySelectorAll('.tab-list button')).some(button => button.textContent.trim() === 'Ledger')`), false);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.scope-switch button'),
      button => [button.textContent, button.getAttribute('aria-pressed')])`), [['Notes', 'true'], ['Ledger', 'false']]);
    await noLedgerWork();
    await openLedger();
    await ledgerStatus('Ledger synced');
    assert.equal(await run(`document.querySelector('.ledger-view > .ledger-actions .ledger-hint') === null`), true);
    assert.equal(await run(`document.querySelector('.sync-avatar').dataset.syncStatus`), 'synced');
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.scope-switch button'),
      button => [button.textContent, button.getAttribute('aria-pressed')])`), [['Notes', 'false'], ['Ledger', 'true']]);
    assert.equal(await run(`document.querySelectorAll('.app-header').length`), 1);
    assert.equal(await run(`document.querySelector('.ledger-actions button[aria-label="Back to Lists"]') === null`), true);
    await send('Emulation.clearDeviceMetricsOverride');
    await wait(`Boolean(document.querySelector('.sync-panel__account .scope-switch'))`);
    assert.equal(await run(`document.querySelector('.ledger-totals dd.ledger-balance--nonnegative').textContent`), '0');
    assert.deepEqual(await run('driveTest.ledgerDocument().accounts'), []);
    await clickText('.ledger button', 'Add Entry');
    await entryTitle('Add Entry');
    assert.equal(await run(`document.querySelector('.ledger-entry-footer button[type="submit"]').disabled`), true);
    assert.equal(await run(`document.querySelectorAll('.ledger-account-picker .ledger-dropdown__options li').length`), 1);
    await click('.ledger-entry-modal__close');
    await entryClosed();
    await ledgerTitle('Ledger');
    await clickText('.ledger button', 'Create account');
    assert.equal(await run(`document.querySelector('.ledger-dialog input[name="name"]').maxLength`), 16);
    await enterText('.ledger-dialog input[name="name"]', '12345678901234567');
    assert.equal(await run(`document.querySelector('.ledger-dialog input[name="name"]').value`), '1234567890123456');
    await run(`document.querySelector('.ledger-dialog input[name="name"]').select()`);
    assert.equal(await run(`document.querySelector('.ledger-dialog textarea') === null`), true);
    assert.equal(await run(`document.querySelectorAll('.ledger-dialog select').length`), 1);
    assert.deepEqual(await run(`Array.from(document.querySelector('.ledger-dialog select[name="currency"]').options)
      .map(option => option.value).filter(Boolean)`), ['EUR', 'INR']);
    assert.equal(await run(`document.querySelector('${namePicker('counterparty')} .ledger-dropdown__value').textContent`), 'None');
    assert.equal(await run(`document.querySelector('${namePicker('trackedFor')} .ledger-dropdown__value').textContent`), 'Me');
    await enterText('.ledger-dialog input[name="name"]', 'Home loan');
    for (const field of ['counterparty', 'trackedFor']) {
      const picker = namePicker(field);
      await click(`${picker} summary`);
      await enterText(`${picker} input[type="search"]`, '12345678901234567');
      assert.equal(await run(`document.querySelector('${picker} .ledger-dropdown__add').disabled`), true);
      await click(`${picker} summary`);
    }
    assert.equal(await run(`Array.from(document.querySelectorAll('.ledger-dialog .ledger-fields > label, .ledger-dialog .ledger-field-label'))
      .every(label => getComputedStyle(label).textAlign === 'left')`), true);
    await setField('.ledger-dialog select[name="currency"]', 'INR');
    await addName('counterparty', '  First Bank  ');
    await addName('trackedFor', '  Parent  ');
    assert.equal(await run(`document.querySelector('${namePicker('counterparty')} .ledger-dropdown__value').textContent`), 'First Bank');
    assert.equal(await run(`document.querySelector('${namePicker('trackedFor')} .ledger-dropdown__value').textContent`), 'Parent');
    await enterText('.ledger-dialog input[name="openingBalance"]', '-1000');
    await run('driveTest.failLedgerPut = true');
    await clickText('.ledger-dialog button', 'Save');
    await wait(`document.querySelector('.ledger-dialog [role="alert"]')?.textContent.includes('could not save')`);
    assert.equal(await run(`document.querySelector('.ledger .toast--success') === null`), true);
    assert.equal(await run(`document.querySelector('.ledger-dialog input[name="name"]').value`), 'Home loan');
    assert.equal(await run(`document.querySelector('${namePicker('trackedFor')} .ledger-dropdown__value').textContent`), 'Parent');
    assert.deepEqual(await run('driveTest.ledgerDocument().accounts'), []);
    await run('driveTest.failLedgerPut = false');
    await clickText('.ledger-dialog button', 'Save');
    await ledgerTitle('Home loan');
    assert.equal(await run(`document.querySelector('.ledger .toast-message')?.textContent`), 'Home loan account created.');
    await ledgerStatus('Ledger synced');
    assert.equal(await run('driveTest.ledgerDocument().entries[0].amountMinor'), -100000);
    assert.equal(await run(`Boolean(document.querySelector('.ledger-totals dd.ledger-balance--negative'))`), true);
    assert.match(await run(`document.querySelector('.ledger-heading small').textContent`), /^Debt/);
    const ledgerCalls = await run('driveTest.ledgerCalls.length');
    await click('.ledger-heading__back');
    await clickText('.ledger button', 'Add Entry');
    await entryTitle('Add Entry');
    await click('.ledger-account-picker summary');
    await clickText('.ledger-account-picker button', 'Home loan · INR');
    assert.match(await run(`document.querySelector('.ledger summary').textContent`), /Home loan/);
    await setField('.ledger select[name="type"]', 'money_received');
    await enterText('.ledger input[name="amount"]', '5.10');
    await enterText('.ledger textarea[name="description"]', 'Keep this draft');
    await click('.ledger summary');
    await clickText('.ledger-account-picker button', '+ Create account');
    await addName('counterparty', 'Canceled name');
    await clickText('.ledger-dialog button', 'Cancel');
    assert.match(await run(`document.querySelector('.ledger summary').textContent`), /Home loan/);
    assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').value`), '5.10');
    await delay(1650);
    assert.equal(await run('driveTest.ledgerCalls.length'), ledgerCalls);

    await click('.ledger summary');
    await clickText('.ledger-account-picker button', '+ Create account');
    await enterText('.ledger-dialog input[name="name"]', 'Friend');
    await setField('.ledger-dialog select[name="currency"]', 'EUR');
    const counterpartyPicker = namePicker('counterparty');
    await click(`${counterpartyPicker} summary`);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('${counterpartyPicker} button'), button => button.textContent.trim())`),
      ['None', 'First Bank', '+ Add new']);
    await enterText(`${counterpartyPicker} input[type="search"]`, ' first BANK ');
    await clickText(`${counterpartyPicker} button`, '+ Add new');
    assert.equal(await run(`document.querySelector('${counterpartyPicker} .ledger-dropdown__value').textContent`), 'First Bank');
    const trackedForPicker = namePicker('trackedFor');
    await click(`${trackedForPicker} summary`);
    await enterText(`${trackedForPicker} input[type="search"]`, 'par');
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('${trackedForPicker} button'), button => button.textContent.trim())`),
      ['Parent', '+ Add new']);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    assert.equal(await run('document.activeElement.textContent'), 'Parent');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    assert.equal(await run(`document.querySelector('${trackedForPicker} .ledger-dropdown__value').textContent`), 'Parent');
    await clickText('.ledger-dialog button', 'Save');
    await wait(`document.querySelector('.ledger summary')?.textContent.includes('Friend')`);
    assert.equal(await run(`document.querySelector('.ledger .toast-message')?.textContent`), 'Friend account created.');
    assert.equal(await run(`document.querySelector('.ledger textarea[name="description"]').value`), 'Keep this draft');
    assert.equal(await run(`document.querySelector('.ledger select[name="type"] option:checked').textContent`), 'Money received');
    await setField('.ledger select[name="type"]', 'money_given');
    await run('driveTest.ledgerFailure = true');
    await run('driveTest.failLedgerPut = true');
    await clickText('.ledger-entry-form button[type="submit"]', 'Save');
    await wait(`document.querySelector('.ledger-entry-form [role="alert"]')?.textContent.includes('could not save')`);
    assert.equal(await run(`document.querySelector('.ledger .toast-message')?.textContent`), 'Friend account created.');
    assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').value`), '5.10');
    await run('driveTest.failLedgerPut = false');
    await run(`{
      const form = document.querySelector('.ledger-entry-form');
      form.requestSubmit();
      form.requestSubmit();
    }`);
    await entryClosed();
    await ledgerTitle('Friend');
    assert.equal(await run(`document.querySelector('.ledger .toast-message')?.textContent`), 'Entry added to Friend account.');
    await ledgerStatus('Ledger sync needs attention');
    assert.equal(await run(`document.querySelector('.app-header .sync-status .status-badge').classList.contains('state-sync-failed')`), true);
    assert.equal(await run(`document.querySelectorAll('.ledger tbody tr').length`), 1);
    assert.match(await run(`document.querySelector('.ledger tbody').textContent`), /5\.10/);
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.equal(await run('driveTest.puts'), listWrites);
    assert.deepEqual(await run(storedDocument(ownerKey)), listsBefore);

    await clickText('.ledger button', 'Add Entry');
    await setField('.ledger select[name="type"]', 'money_given');
    await enterText('.ledger input[name="amount"]', '1');
    await clickText('.ledger-entry-form button[type="submit"]', 'Save');
    await entryClosed();
    await ledgerTitle('Friend');
    await leaveLedger();
    const callsBeforeLeaving = await run('driveTest.ledgerCalls.length');
    await selectList('List A');
    await click('[title="Sign out"]');
    await status('Local only');
    assert.equal(await run(ledgerNav), false);
    await delay(1650);
    assert.equal(await run('driveTest.ledgerCalls.length'), callsBeforeLeaving);
    await connectFirstTime();
    await reload('Synced');
    await wait(ledgerNav);
    await noLedgerWork();
    await openLedger();
    await ledgerStatus('Ledger synced');
    const remote = await run('driveTest.ledgerDocument()');
    assert.equal(remote.schemaVersion, 2);
    assert.deepEqual(remote.entries.map(({ amountMinor }) => amountMinor), [-100000, 510, 100]);
    assert.deepEqual(remote.accounts.map(({ currency }) => currency), ['INR', 'EUR']);
    assert.deepEqual(remote.accounts.map(({ counterparty, trackedFor }) => [counterparty, trackedFor]),
      [['First Bank', 'Parent'], ['First Bank', 'Parent']]);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-totals dt'), term => term.textContent)`), ['Balance']);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-totals dd'), value => [
      value.textContent.replace(/\\s/g, ''),
      value.className,
    ])`), [['-INR1,000.00', 'ledger-balance--negative'], ['EUR6.10', 'ledger-balance--nonnegative']]);

    await openLedgerAccount('Friend');
    const tableValues = await run(`Array.from(document.querySelectorAll('.ledger-table tbody tr'),
      row => Array.from(row.cells).slice(0, -1).map(cell => cell.textContent))`);
    assert.equal(tableValues.length, 2);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-table tbody tr:first-child .ledger-entry-actions button'),
      button => [button.getAttribute('aria-label'), button.title, button.querySelector('.ri').classList[1], button.textContent.trim()])`),
      [['Edit Entry', 'Edit Entry', 'ri-pencil-line', ''], ['Delete Entry', 'Delete Entry', 'ri-delete-bin-line', '']]);
    assert.equal(await run(`(() => {
      const buttons = document.querySelectorAll('.ledger-table tbody tr:first-child .ledger-entry-actions button');
      const edit = buttons[0].getBoundingClientRect();
      const remove = buttons[1].getBoundingClientRect();
      return edit.top === remove.top && edit.right < remove.left;
    })()`), true);
    assert.equal(await run(`document.querySelector('.ledger-totals dd').textContent.includes('EUR')`), true);
    assert.equal(await run(`document.querySelector('.ledger-totals dt .ri') === null`), true);
    await setMobileViewport();
    await wait(`document.querySelectorAll('.ledger-entry-block').length === 2`);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-heading-action'), button => [
      button.getAttribute('aria-label'),
      button.querySelector('.ledger-heading-action__icon').classList[1],
      getComputedStyle(button.querySelector('.ledger-heading-action__label')).display,
    ])`), [['Add Entry', 'ri-file-add-line', 'none'], ['Edit Account', 'ri-edit-2-line', 'none'],
      ['Delete Account', 'ri-delete-bin-line', 'none']]);
    assert.equal(await run(`document.querySelectorAll('.ledger-totals dt .ri').length`), 3);
    assert.equal(await run(`Array.from(document.querySelectorAll('.ledger-totals dd'))
      .every(total => total.textContent.includes('€') && !total.textContent.includes('EUR'))`), true);
    assert.equal(await run(`document.querySelector('.ledger-totals__label').textContent`), 'Balance');
    assert.equal(await run(`getComputedStyle(document.querySelector('.ledger-totals__label')).clipPath`), 'inset(50%)');
    assert.equal(await run(`document.querySelector('.ledger table') === null`), true);
    const mobileTitles = await run(`Array.from(document.querySelectorAll('.ledger-entry-block .todo-task-content__title-ledger'),
      title => title.textContent)`);
    assert.equal(mobileTitles.length, 2);
    assert.ok(mobileTitles.every(title => /^.+ € • \d{2}\/\d{2}\/\d{2}$/.test(title)));
    assert.equal(mobileTitles.some(title => title.startsWith('5.10 € • ')), true);
    const mobileDates = await run(`Array.from(document.querySelectorAll('.ledger-entry-block .todo-task-content__title-ledger > .todo-task-content__description-ledger'),
      date => date.textContent)`);
    assert.equal(mobileDates.length, 2);
    assert.ok(mobileDates.every(date => /^\d{2}\/\d{2}\/\d{2}$/.test(date)));
    assert.equal(await run(`document.querySelector('.ledger-entry-block .ledger-entry-content > .todo-task-content__description-ledger').textContent`), 'Keep this draft');
    assert.equal(await run(`document.querySelector('.ledger-entry-field, .ledger-entry-block input[type="checkbox"], .ledger-entry-block .ri-star-line, .ledger-entry-block .ri-eye-line') === null`), true);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-entry-flow .ri'), icon => icon.classList[1])`),
      ['ri-arrow-up-circle-line', 'ri-arrow-up-circle-line']);
    assert.equal(await run(`(() => {
      const block = document.querySelector('.ledger-entry-block');
      const icon = block.querySelector('.ledger-entry-flow').getBoundingClientRect();
      const title = block.querySelector('.todo-task-content__title-ledger').getBoundingClientRect();
      return icon.right <= title.left && getComputedStyle(block.querySelector('.todo-row')).display === 'flex';
    })()`), true);
    assert.equal(await run(`document.querySelector('.ledger-entry-block .todo-menu') === null`), true);
    assert.equal(await run(`document.querySelector('.search-floating-button') !== null`), true);
    assert.equal(await run(`document.querySelectorAll('.ledger-entry-block > button').length`), 2);
    assert.equal(await run('document.documentElement.scrollWidth'), 360);
    assert.equal(await run(`Array.from(document.querySelectorAll('.ledger-heading-action')).every(button => {
      const rect = button.getBoundingClientRect();
      return rect.width === 30 && rect.height === 30;
    })`), true);
    assert.equal(await run(`Array.from(document.querySelectorAll('.ledger-entry-outflow')).every(element =>
      getComputedStyle(element).color === getComputedStyle(document.querySelector('.scope-switch button[aria-pressed="false"]')).color)`), true);
    const entriesBeforeCanceledAdd = await run('driveTest.ledgerDocument().entries');
    await click('.ledger-heading button[aria-label="Add Entry"]');
    await entryTitle('Add Entry');
    await ledgerTitle('Friend');
    assert.equal(await run(`document.querySelector('.ledger-account-picker') === null`), true);
    await wait(`document.querySelector('.search-floating-button') === null`);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-entry-footer button'),
      button => button.textContent.trim())`), ['Cancel', 'Save']);
    await send('Emulation.setDeviceMetricsOverride', {
      width: 360, height: 900, deviceScaleFactor: 1, mobile: true,
    });
    assert.equal(await run(`(() => {
      const textarea = document.querySelector('.ledger textarea').getBoundingClientRect();
      const footer = document.querySelector('.ledger-entry-footer').getBoundingClientRect();
      const buttons = Array.from(document.querySelectorAll('.ledger-entry-footer button'),
        button => button.getBoundingClientRect());
      return Math.round(footer.top - textarea.bottom) >= 12 &&
        footer.bottom <= innerHeight - 12 && textarea.height > 200 &&
        buttons[0].top === buttons[1].top && buttons[0].right < buttons[1].left;
    })()`), true);
    await setMobileViewport();
    await setField('.ledger select[name="type"]', 'money_given');
    await enterText('.ledger input[name="amount"]', '3');
    await enterText('.ledger textarea', 'Discard this entry');
    await clickText('.ledger-entry-footer button', 'Cancel');
    await entryClosed();
    await ledgerTitle('Friend');
    await wait(`document.querySelector('.search-floating-button') !== null`);
    assert.equal(await run(`document.querySelectorAll('.ledger-entry-block').length`), 2);
    assert.deepEqual(await run('driveTest.ledgerDocument().entries'), entriesBeforeCanceledAdd);
    await click('.ledger-heading__back');
    await ledgerTitle('Ledger');
    await click('.ledger-heading button[aria-label="Add Entry"]');
    await entryTitle('Add Entry');
    assert.equal(await run(`document.querySelector('.ledger-account-picker') !== null`), true);
    await wait(`document.querySelector('.search-floating-button') === null`);
    await clickText('.ledger-entry-footer button', 'Cancel');
    await entryClosed();
    await ledgerTitle('Ledger');
    await wait(`document.querySelector('.search-floating-button') !== null`);
    await openLedgerAccount('Friend');
    await click('.ledger-entry-content');
    await entryTitle('Edit Entry • Friend');
    await ledgerTitle('Friend');
    await wait(`document.querySelector('.search-floating-button') === null`);
    assert.equal(await run(`document.querySelector('.ledger-entry-modal h3 small').textContent`), 'Friend');
    assert.equal(await run(`document.querySelector('.ledger-entry-form input[readonly]') === null`), true);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-entry-footer button'),
      button => button.textContent.trim())`), ['Cancel', 'Save']);
    assert.equal(await run(`document.querySelector('.ledger-entry-modal__header button[aria-label="Delete Entry"]') !== null`), true);
    assert.equal(await run(`document.querySelector('.ledger-entry-footer button[aria-label="Edit Entry"]') === null`), true);
    await send('Emulation.setDeviceMetricsOverride', {
      width: 360, height: 900, deviceScaleFactor: 1, mobile: true,
    });
    assert.equal(await run(`(() => {
      const description = document.querySelector('.ledger textarea').getBoundingClientRect();
      const footer = document.querySelector('.ledger-entry-footer').getBoundingClientRect();
      return Math.round(footer.top - description.bottom) >= 12 && footer.bottom <= innerHeight - 12 &&
        description.height > 200;
    })()`), true);
    await setMobileViewport();
    assert.equal(await run(`(() => {
      const footer = document.querySelector('.ledger-entry-footer');
      const buttons = Array.from(footer.querySelectorAll('button'), button => button.getBoundingClientRect());
      const textarea = document.querySelector('.ledger textarea').getBoundingClientRect();
      const close = document.querySelector('.ledger-entry-modal__close').getBoundingClientRect();
      const remove = document.querySelector('.ledger-entry-modal__header button[aria-label="Delete Entry"]').getBoundingClientRect();
      return buttons[0].top === buttons[1].top && buttons[0].right < buttons[1].left &&
        remove.top === close.top && remove.right < close.left &&
        footer.getBoundingClientRect().bottom <= innerHeight &&
        textarea.bottom <= footer.getBoundingClientRect().top &&
        parseFloat(getComputedStyle(document.querySelector('.ledger input[name="amount"]')).fontSize) < 16;
    })()`), true);
    await setField('.ledger textarea', 'Unsaved mobile draft');
    await click('.ledger-entry-modal__header button[aria-label="Delete Entry"]');
    await wait(`document.querySelector('[role="alertdialog"]')?.getAttribute('aria-label') === 'Delete Entry'`);
    await clickText('[role="alertdialog"] button', 'Cancel');
    await entryTitle('Edit Entry • Friend');
    assert.equal(await run(`document.querySelector('.ledger textarea').value`), 'Unsaved mobile draft');
    await clickText('.ledger-entry-form button', 'Cancel');
    await entryClosed();
    await wait(`document.querySelectorAll('.ledger-entry-block').length === 2`);
    await wait(`document.querySelector('.search-floating-button') !== null`);
    await run(`document.querySelector('.ledger-entry-button').focus()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await entryTitle('Edit Entry • Friend');
    await wait(`document.querySelector('.search-floating-button') === null`);
    await click('.ledger-entry-modal__close');
    await entryClosed();
    await wait(`document.querySelector('.search-floating-button') !== null`);
    await ledgerTitle('Friend');
    await send('Emulation.clearDeviceMetricsOverride');
    await wait(`document.querySelectorAll('.ledger-table tbody tr').length === 2`);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ledger-table tbody tr'),
      row => Array.from(row.cells).slice(0, -1).map(cell => cell.textContent))`), tableValues);

    await run('driveTest.calls.length = 0');
    assert.equal(await run(`document.querySelector('.ledger-heading button[aria-label="Edit Account"]').classList.contains('btn-outline')`), true);
    await clickText('.ledger-heading button', 'Edit Account');
    assert.equal(await run(`document.querySelector('.ledger-dialog input[name="name"]').value`), 'Friend');
    assert.equal(await run(`document.querySelector('.ledger-dialog select[name="currency"]').disabled`), true);
    assert.equal(await run(`document.querySelector('.ledger-dialog textarea') === null`), true);
    await enterText('.ledger-dialog input[name="name"]', ' loan');
    await clickText('.ledger-dialog button', 'Save');
    await ledgerTitle('Friend loan');
    await ledgerStatus('Ledger synced');
    await run(`Array.from(document.querySelectorAll('.ledger tbody tr'))
      .find(row => row.textContent.includes('Keep this draft')).querySelector('button').click()`);
    await entryTitle('Edit Entry • Friend loan');
    assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').value`), '5.10');
    await setField('.ledger select[name="type"]', 'money_received');
    await clickText('.ledger-entry-form button[type="submit"]', 'Save');
    await entryClosed();
    await ledgerTitle('Friend loan');
    assert.match(await run(`document.querySelector('.ledger-heading small').textContent`), /^Debt/);
    await ledgerStatus('Ledger synced');
    await run(`Array.from(document.querySelectorAll('.ledger tbody tr'))
      .find(row => row.textContent.includes('Keep this draft')).querySelector('button').click()`);
    await entryTitle('Edit Entry • Friend loan');
    await setField('.ledger select[name="type"]', 'money_given');
    await run(`document.querySelector('.ledger input[name="amount"]').select()`);
    await send('Input.insertText', { text: '6.25' });
    await clickText('.ledger-entry-form button[type="submit"]', 'Save');
    await entryClosed();
    await ledgerTitle('Friend loan');
    assert.match(await run(`document.querySelector('.ledger-heading small').textContent`), /^Credit/);
    await ledgerStatus('Ledger synced');
    assert.deepEqual(await run('driveTest.calls'), []);
    const editedRemote = await run('driveTest.ledgerDocument()');
    assert.equal(editedRemote.accounts[1].id, remote.accounts[1].id);
    assert.equal(editedRemote.accounts[1].name, 'Friend loan');
    assert.equal(editedRemote.entries[1].id, remote.entries[1].id);
    assert.equal(editedRemote.entries[1].amountMinor, 625);
    assert.equal(editedRemote.entries[1].description, 'Keep this draft');

    await leaveLedger();
    await run(`void (window.savedHeader = document.querySelector('.app-header'))`);
    const callsBeforeSearch = await run('driveTest.ledgerCalls.length');
    await click('.global-search button');
    await enterText('.global-search__panel input', 'Keep this draft');
    await wait(`Array.from(document.querySelectorAll('.search-result-item')).some(item => item.textContent.includes('Friend loan'))`);
    assert.ok((await run(`driveTest.ledgerCalls.slice(${callsBeforeSearch})`)).every(({ method }) => method === 'GET'));
    assert.deepEqual(await run('driveTest.ledgerDocument()'), editedRemote);
    await click('.search-result-item');
    await ledgerTitle('Friend loan');
    await ledgerStatus('Ledger synced');
    await wait(`document.activeElement?.id === 'ledger-entry-${editedRemote.entries[1].id}'`);
    assert.equal(await run(`document.querySelector('.app-header') === window.savedHeader`), true);
    await click('.global-search button');
    await enterText('.global-search__panel input', 'Tasks');
    await wait(`Boolean(document.querySelector('.search-result-item'))`);
    await click('.search-result-item');
    await listSelected('List A');
    assert.equal(await run(`document.querySelector('.ledger') === null`), true);
    assert.equal(await run(`document.querySelector('.app-header') === window.savedHeader`), true);
    await setMobileViewport();
    await wait(`Boolean(document.querySelector('.search-floating-button'))`);
    await click('.search-floating-button');
    await enterText('.global-search__panel input', 'Keep this draft');
    await wait(`Boolean(document.querySelector('.search-result-item'))`);
    await click('.search-result-item');
    await ledgerTitle('Friend loan');
    await ledgerStatus('Ledger synced');
    await wait(`document.activeElement?.id === 'ledger-entry-${editedRemote.entries[1].id}'`);
    assert.equal(await run(`(() => {
      const rect = document.querySelector('.search-floating-button').getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    })()`), true);
    await leaveLedger();
    await send('Emulation.clearDeviceMetricsOverride');
    await wait(`Boolean(document.querySelector('.global-search button'))`);
    const callsBeforeGate = await run('driveTest.ledgerCalls.length');
    await run(`void (driveTest.ledgerGate = new Promise(resolve => { driveTest.releaseLedger = resolve; }))`);
    await openLedger();
    await ledgerStatus('Syncing Ledger');
    await wait(`driveTest.ledgerCalls.length > ${callsBeforeGate}`);
    await run(`
      const key = 'textbook_google_authorization';
      localStorage.setItem(key, JSON.stringify({
        ...JSON.parse(localStorage.getItem(key)), accessToken: 'wrong-owner-token',
      }));
      dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }));
    `);
    await wait(`document.querySelector('.ledger') === null`);
    await run('driveTest.releaseLedger()');
    await wait('driveTest.didAbortLedger === true');
    await status('Reconnect');
    assert.equal(await run(ledgerNav), false);
    assert.deepEqual(await run('driveTest.ledgerDocument()'), editedRemote);
  });

  await t.test('legacy Ledger snapshots migrate locally before Drive can be reached', async () => {
    await reset();
    await run(`sessionStorage.setItem('test-approved-google-user', 'yes')`);
    await connectFirstTime();
    const listsBefore = await run(storedDocument(ownerKey));
    const timestamp = '2026-01-01T10:00:00.000Z';
    const legacy = {
      schemaVersion: 1, ownerUserId: 'owner', updatedAt: timestamp,
      accounts: [{
        id: 'legacy-loan', name: 'Legacy loan', type: 'payable', currency: 'EUR',
        trackedFor: 'Me', createdAt: timestamp, updatedAt: timestamp,
      }],
      entries: [
        { id: 'old-opening', type: 'opening_balance', amountMinor: 10000, date: '2026-01-01' },
        { id: 'old-increase', type: 'increase', amountMinor: 2000, date: '2026-01-02' },
        { id: 'old-repayment', type: 'settlement', amountMinor: 3000, date: '2026-01-03', description: 'Original note' },
      ].map((entry) => ({ ...entry, accountId: 'legacy-loan', createdAt: timestamp })),
    };
    const legacyRecord = { revision: 'legacy-local', document: legacy, isDirty: false, remoteFile: { id: 'ledger-file', version: '1' } };
    const ledgerStore = (mode, operation) => `new Promise((resolve, reject) => {
      const request = indexedDB.open('textbook-ledger', 1);
      request.onerror = () => reject(request.error);
      request.onupgradeneeded = () => request.result.createObjectStore('ledger-documents');
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction('ledger-documents', ${JSON.stringify(mode)});
        const store = transaction.objectStore('ledger-documents');
        const operation = ${operation};
        transaction.oncomplete = () => { db.close(); resolve(operation.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    })`;
    await run(ledgerStore('readwrite', `store.put(${JSON.stringify(legacyRecord)}, 'production/owner')`));
    await run(`
      sessionStorage.setItem('mock-ledger-document', ${JSON.stringify(JSON.stringify(legacy))});
      sessionStorage.setItem('mock-ledger-version', '1');
      driveTest.ledgerFailure = true;
      driveTest.calls.length = 0;
    `);
    await clickText('.scope-switch button', 'Ledger');
    await wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent.includes('sync needs attention')`);
    const cached = await run(ledgerStore('readonly', `store.get('production/owner')`));
    assert.equal(cached.document.schemaVersion, 2);
    assert.equal(cached.isDirty, true);
    assert.deepEqual(cached.syncBase, cached.document);
    assert.deepEqual(cached.document.entries.map(({ type, amountMinor }) => [type, amountMinor]),
      [['opening_balance', -10000], ['money_received', 2000], ['money_given', 3000]]);
    assert.ok(cached.document.accounts.every((account) => !('type' in account)));
    assert.deepEqual(await run('driveTest.ledgerDocument()'), legacy);
    await openLedgerAccount('Legacy loan');
    await ledgerTitle('Legacy loan');
    assert.match(await run(`document.querySelector('.ledger-heading small').textContent`), /^Debt/);
    assert.match(await run(`document.querySelector('.ledger-totals dd').textContent`), /-(?:EUR\s+|€)90\.00/);
    await run('driveTest.ledgerFailure = false');
    await clickText('.ledger button', 'Retry Ledger sync');
    await wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent === 'Ledger synced'`);
    const uploaded = await run('driveTest.ledgerDocument()');
    assert.equal(uploaded.schemaVersion, 2);
    assert.deepEqual(uploaded.entries, cached.document.entries);
    assert.equal(uploaded.entries[2].description, 'Original note');
    assert.equal((await run(ledgerStore('readonly', `store.get('production/owner')`))).isDirty, false);
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.deepEqual(await run(storedDocument(ownerKey)), listsBefore);
  });

  await t.test('Ledger confirms deletions, keeps them through failed sync, and leaves Lists untouched', async () => {
    await reset();
    await run(`sessionStorage.setItem('test-approved-google-user', 'yes')`);
    await connectFirstTime();
    const listsBefore = await run(storedDocument(ownerKey));
    const timestamp = '2026-01-01T10:00:00.000Z';
    const remote = {
      schemaVersion: 2, ownerUserId: 'owner', updatedAt: timestamp,
      accounts: [{ id: 'to-delete', name: 'Loan' }, { id: 'retain', name: 'Other' }].map((account) => ({
        ...account, currency: 'EUR', trackedFor: 'Me', createdAt: timestamp, updatedAt: timestamp,
      })),
      entries: [
        { id: 'keep-until-account-deleted', accountId: 'to-delete', type: 'opening_balance', amountMinor: 10000, date: '2026-01-01' },
        { id: 'delete-entry', accountId: 'to-delete', type: 'money_received', amountMinor: 2000, date: '2026-01-02' },
        { id: 'keep-other', accountId: 'retain', type: 'opening_balance', amountMinor: -3000, date: '2026-01-01' },
      ].map((entry) => ({ ...entry, createdAt: timestamp })),
    };
    await run(`
      sessionStorage.setItem('mock-ledger-document', ${JSON.stringify(JSON.stringify(remote))});
      sessionStorage.setItem('mock-ledger-version', '1');
      driveTest.calls.length = 0;
    `);
    const deleteDialog = '[role="alertdialog"]';
    const ledgerSynced = () => wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent === 'Ledger synced'`);
    await clickText('.scope-switch button', 'Ledger');
    await ledgerSynced();
    assert.deepEqual(await run(`(() => {
      const style = getComputedStyle(document.querySelector('.ledger-account'));
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft];
    })()`), ['2px', '6px', '2px', '6px']);
    await openLedgerAccount('Loan');
    await click('.ledger-table tbody tr:first-child button[aria-label="Delete Entry"]');
    assert.equal(await run('document.activeElement.textContent'), 'Cancel');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(`!document.querySelector('${deleteDialog}')`);
    assert.equal(await run(`document.querySelectorAll('.ledger-table tbody tr').length`), 2);

    await click('.ledger-table tbody tr:first-child button[aria-label="Delete Entry"]');
    await run('driveTest.failLedgerPut = true');
    await clickText(`${deleteDialog} button`, 'Delete');
    await wait(`Boolean(document.querySelector('${deleteDialog} [role="alert"]'))`);
    assert.equal(await run(`document.querySelectorAll('.ledger-table tbody tr').length`), 2);

    await run('driveTest.failLedgerPut = false; driveTest.ledgerFailure = true');
    await clickText(`${deleteDialog} button`, 'Delete');
    await wait(`!document.querySelector('${deleteDialog}') && document.querySelectorAll('.ledger-table tbody tr').length === 1`);
    assert.match(await run(`document.querySelector('.ledger-totals dd').textContent`), /(?:EUR\s+|€)100\.00/);
    await wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent.includes('sync needs attention')`);
    assert.deepEqual(await run('driveTest.ledgerDocument()'), remote);
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.deepEqual(await run(storedDocument(ownerKey)), listsBefore);

    await clickText('.scope-switch button', 'Notes');
    await reload('Synced');
    await clickText('.scope-switch button', 'Ledger');
    await ledgerSynced();
    assert.deepEqual(await run('driveTest.ledgerDocument().entries.map(({ id }) => id)'), ['keep-until-account-deleted', 'keep-other']);

    await openLedgerAccount('Loan');
    await clickText('.ledger-heading button', 'Delete Account');
    assert.match(await run(`document.querySelector('${deleteDialog} p').textContent`), /Loan.*all its entries/);
    const versionBeforeDeletion = await run(`Number(sessionStorage.getItem('mock-ledger-version'))`);
    await clickText(`${deleteDialog} button`, 'Delete');
    await ledgerTitle('Ledger');
    await wait(`Number(sessionStorage.getItem('mock-ledger-version')) > ${versionBeforeDeletion}`);
    await ledgerSynced();
    assert.deepEqual(await run('driveTest.ledgerDocument().accounts.map(({ id }) => id)'), ['retain']);
    assert.deepEqual(await run('driveTest.ledgerDocument().entries.map(({ id }) => id)'), ['keep-other']);
    assert.equal(await run(`Boolean(document.querySelector('.ledger .toast-message')?.textContent.includes('deleted'))`), true);
  });

  for (const isMobile of [false, true]) {
    await t.test(`Ledger entry modals preserve context and explicit dismissal on ${isMobile ? 'mobile' : 'desktop'}`, async () => {
      await reset();
      if (isMobile) {
        await send('Emulation.setDeviceMetricsOverride', {
          width: 360, height: 800, deviceScaleFactor: 1, mobile: true,
        });
      }
      await run(`sessionStorage.setItem('test-approved-google-user', 'yes')`);
      await connectFirstTime();
      const timestamp = '2026-01-01T10:00:00.000Z';
      const remote = {
        schemaVersion: 2, ownerUserId: 'owner', updatedAt: timestamp,
        accounts: [{ id: 'loan', name: 'Loan' }, { id: 'other', name: 'Other' }].map((account) => ({
          ...account, currency: 'EUR', trackedFor: 'Me', createdAt: timestamp, updatedAt: timestamp,
        })),
        entries: [
          { id: 'opening', accountId: 'loan', type: 'opening_balance', amountMinor: 10000, date: '2026-01-01' },
          { id: 'editable', accountId: 'loan', type: 'money_given', amountMinor: 1200, date: '2026-01-02', description: 'Original' },
        ].map((entry) => ({ ...entry, createdAt: timestamp })),
      };
      await run(`
        sessionStorage.setItem('mock-ledger-document', ${JSON.stringify(JSON.stringify(remote))});
        sessionStorage.setItem('mock-ledger-version', '1');
      `);
      const synced = () => wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent === 'Ledger synced'`);
      const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, modifiers });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers });
      };
      const setSelect = (value) => run(`{
        const select = document.querySelector('.ledger-entry-form select[name="type"]');
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }`);
      const enter = async (selector, value) => {
        await run(`document.querySelector(${JSON.stringify(selector)}).focus(); document.querySelector(${JSON.stringify(selector)}).select()`);
        await send('Input.insertText', { text: value });
      };
      const rememberUnderlay = () => run(`void (window.entryUnderlay = document.querySelector('.ledger-table, .ledger-accounts'))`);
      const assertUnderlay = async (title) => {
        await ledgerTitle(title);
        assert.equal(await run(`window.entryUnderlay === document.querySelector('.ledger-table, .ledger-accounts')`), true);
      };
      const openAdd = async () => {
        await run(`void (window.entryOpener = document.querySelector('.ledger-heading button[aria-label="Add Entry"]')); entryOpener.focus()`);
        await click('.ledger-heading button[aria-label="Add Entry"]');
        await entryTitle('Add Entry');
      };
      const openEdit = async () => {
        const selector = isMobile ? '#ledger-entry-editable' : '#ledger-entry-editable button[aria-label="Edit Entry"]';
        await run(`void (window.entryOpener = document.querySelector(${JSON.stringify(selector)})); entryOpener.focus()`);
        await click(selector);
        await entryTitle('Edit Entry • Loan');
      };
      const closeAndCheck = async (withCancel = false) => {
        if (withCancel) await clickText('.ledger-entry-footer button', 'Cancel');
        else await click('.ledger-entry-modal__close');
        await entryClosed();
        assert.equal(await run(`document.activeElement === window.entryOpener`), true);
        assert.notEqual(await run(`document.body.style.overflow`), 'hidden');
      };
      const assertModalSafety = async () => {
        assert.equal(await run(`document.activeElement === document.querySelector('.ledger-entry-modal h3')`), true);
        assert.equal(await run(`document.body.style.overflow`), 'hidden');
        assert.equal(await run(`document.querySelector('.ledger-entry-modal .ledger-heading__back') === null`), true);
        assert.equal(await run(`document.querySelector('.ledger-entry-modal').getAttribute('closedby')`), 'none');
        await press('Escape', 'Escape', 27);
        assert.equal(await run(`document.querySelector('.ledger-entry-modal').open`), true);
        assert.equal(await run(`(() => {
          const dialog = document.querySelector('.ledger-entry-modal');
          const cancel = new Event('cancel', { cancelable: true });
          dialog.dispatchEvent(cancel);
          if (dialog.requestClose) dialog.requestClose('system-back');
          return cancel.defaultPrevented && dialog.open;
        })()`), true);
        // A real pointer click outside the dialog hits the backdrop, not the page.
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 2, y: 2, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 2, y: 2, button: 'left', clickCount: 1 });
        assert.equal(await run(`document.querySelector('.ledger-entry-modal').open`), true);
        await run(`document.querySelector('.ledger-heading button[aria-label="Add Entry"]').focus()`);
        assert.equal(await run(`document.querySelector('.ledger-entry-modal').contains(document.activeElement)`), true);
        await run(`Array.from(document.querySelectorAll('.ledger-entry-footer button:not(:disabled)')).at(-1).focus()`);
        await press('Tab', 'Tab', 9);
        assert.equal(await run(`document.activeElement === document.querySelector('.ledger-entry-modal__header button')`), true);
        await press('Tab', 'Tab', 9, 8);
        assert.equal(await run(`document.activeElement === Array.from(document.querySelectorAll('.ledger-entry-footer button:not(:disabled)')).at(-1)`), true);
        assert.equal(await run(`(() => {
          const rect = document.querySelector('.ledger-entry-modal').getBoundingClientRect();
          const footer = document.querySelector('.ledger-entry-footer').getBoundingClientRect();
          return rect.top >= 12 && rect.bottom <= innerHeight - 11 &&
            rect.left >= 12 && rect.right <= innerWidth - 11 &&
            rect.width > innerWidth * 0.85 && rect.height > innerHeight * 0.85 &&
            footer.bottom <= rect.bottom && getComputedStyle(document.querySelector('.ledger-entry-form__fields')).overflowY === 'auto';
        })()`), true);
      };

      await clickText('.scope-switch button', 'Ledger');
      await synced();
      const notesBefore = await run(storedDocument(ownerKey));
      const writesBefore = await run('[driveTest.puts, driveTest.ledgerPuts]');
      await run('driveTest.calls.length = 0; driveTest.ledgerCalls.length = 0');
      await rememberUnderlay();
      await openAdd();
      await assertUnderlay('Ledger');
      assert.equal(await run(`Boolean(document.querySelector('.ledger-account-picker'))`), true);
      await assertModalSafety();
      await run(`document.querySelector('.ledger-entry-form').requestSubmit()`);
      assert.equal(await run(`Boolean(document.querySelector('.ledger-entry-modal[open] .ledger-entry-form :invalid'))`), true);
      await closeAndCheck();
      await assertUnderlay('Ledger');
      await openAdd();
      await closeAndCheck(true);

      await openLedgerAccount('Loan');
      await rememberUnderlay();
      await openAdd();
      await assertUnderlay('Loan');
      assert.equal(await run(`document.querySelector('.ledger-account-picker') === null`), true);
      await assertModalSafety();
      await closeAndCheck();
      await openAdd();
      await closeAndCheck(true);
      await openEdit();
      await assertUnderlay('Loan');
      assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').value`), '12.00');
      assert.equal(await run(`document.querySelector('.ledger textarea').value`), 'Original');
      await assertModalSafety();
      await closeAndCheck();
      await openEdit();
      await closeAndCheck(true);
      await click(isMobile ? '#ledger-entry-opening' : '#ledger-entry-opening button[aria-label="Edit Entry"]');
      await entryTitle('Edit Entry • Loan');
      assert.equal(await run(`document.querySelector('.ledger select[name="type"]').value`), 'opening_balance');
      assert.equal(await run(`document.querySelector('.ledger select[name="type"]').disabled`), true);
      assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').inputMode`), 'text');
      assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').value`), '100.00');
      await clickText('.ledger-entry-footer button', 'Cancel');
      await entryClosed();
      await delay(1650);
      assert.deepEqual(await run('[driveTest.puts, driveTest.ledgerPuts]'), writesBefore);
      assert.deepEqual(await run('driveTest.calls'), []);
      assert.deepEqual(await run('driveTest.ledgerCalls'), []);
      assert.deepEqual(await run(storedDocument(ownerKey)), notesBefore);

      // The scrolling field region, not the footer/header, absorbs a short viewport.
      if (isMobile) {
        await openAdd();
        await send('Emulation.setDeviceMetricsOverride', {
          width: 360, height: 320, deviceScaleFactor: 1, mobile: true,
        });
        await wait(`document.querySelector('.ledger-entry-modal').getBoundingClientRect().bottom <= 309`);
        await enter('.ledger textarea', 'Long entry description\n'.repeat(100));
        assert.equal(await run(`document.querySelector('.ledger textarea').scrollHeight > document.querySelector('.ledger textarea').clientHeight`), true);
        const shortLayout = await run(`(() => {
          const fields = document.querySelector('.ledger-entry-form__fields');
          fields.scrollTo({ top: fields.scrollHeight, behavior: 'instant' });
          const footer = document.querySelector('.ledger-entry-footer').getBoundingClientRect();
          const header = document.querySelector('.ledger-entry-modal__header').getBoundingClientRect();
          return { scrollable: fields.scrollHeight > fields.clientHeight, scrolled: fields.scrollTop > 0,
            headerVisible: header.top >= 12, footerVisible: footer.bottom <= innerHeight - 12,
            footerBottom: footer.bottom, height: innerHeight };
        })()`);
        assert.equal(shortLayout.scrollable && shortLayout.scrolled && shortLayout.headerVisible && shortLayout.footerVisible,
          true, JSON.stringify(shortLayout));
        await closeAndCheck();
        await send('Emulation.setDeviceMetricsOverride', {
          width: 360, height: 800, deviceScaleFactor: 1, mobile: true,
        });
      }

      await openAdd();
      await setSelect('money_received');
      await enter('.ledger input[name="amount"]', '7.255');
      assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').getAttribute('aria-invalid')`), 'true');
      assert.equal(await run(`document.querySelector('.ledger-entry-footer button[type="submit"]').disabled`), true);
      await enter('.ledger input[name="amount"]', '7.25');
      await enter('.ledger textarea', 'Keep on storage failure');
      await run('driveTest.failLedgerPut = true');
      await clickText('.ledger-entry-footer button', 'Save');
      await wait(`Boolean(document.querySelector('.ledger-entry-footer [role="alert"]'))`);
      assert.equal(await run(`document.querySelector('.ledger textarea').value`), 'Keep on storage failure');
      assert.equal(await run(`document.querySelector('.ledger input[name="amount"]').value`), '7.25');
      await run(`driveTest.failLedgerPut = false; driveTest.ledgerFailure = true;
        driveTest.ledgerSaveGate = new Promise(resolve => { driveTest.releaseSave = resolve; });
        const form = document.querySelector('.ledger-entry-form'); form.requestSubmit(); form.requestSubmit();`);
      await wait(`document.querySelector('.ledger-entry-modal')?.getAttribute('aria-busy') === 'true'`);
      assert.equal(await run(`Array.from(document.querySelectorAll('.ledger-entry-modal__close, .ledger-entry-footer button')).every(button => button.disabled)`), true);
      await click('.ledger-entry-modal__close');
      await clickText('.ledger-entry-footer button', 'Cancel');
      await press('Escape', 'Escape', 27);
      assert.equal(await run(`document.querySelector('.ledger-entry-modal').open`), true);
      await run('driveTest.releaseSave(); driveTest.ledgerSaveGate = null');
      await entryClosed();
      await assertUnderlay('Loan');
      assert.equal(await run(`document.querySelectorAll('.ledger-table tbody tr, .ledger-entry-block').length`), 3);
      await wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent.includes('sync needs attention')`);
      assert.deepEqual(await run('driveTest.ledgerDocument()'), remote);
      await run('driveTest.ledgerFailure = false');
      await clickText('.ledger-view > .ledger-actions button', 'Retry Ledger sync');
      await synced();
      assert.equal(await run(`driveTest.ledgerDocument().entries.filter(entry => entry.description === 'Keep on storage failure').length`), 1);
      assert.equal(await run(`driveTest.ledgerDocument().entries.find(entry => entry.description === 'Keep on storage failure').accountId`), 'loan');

      await openEdit();
      await enter('.ledger textarea', 'Edited draft');
      await run('driveTest.failLedgerPut = true');
      await clickText('.ledger-entry-footer button', 'Save');
      await wait(`Boolean(document.querySelector('.ledger-entry-footer [role="alert"]'))`);
      assert.equal(await run(`document.querySelector('.ledger textarea').value`), 'Edited draft');
      await run(`driveTest.failLedgerPut = false;
        void (driveTest.ledgerSaveGate = new Promise(resolve => { driveTest.releaseSave = resolve; }));`);
      await clickText('.ledger-entry-footer button', 'Save');
      await wait(`document.querySelector('.ledger-entry-modal')?.getAttribute('aria-busy') === 'true'`);
      assert.equal(await run(`Array.from(document.querySelectorAll('.ledger-entry-modal__header button, .ledger-entry-footer button')).every(button => button.disabled)`), true);
      await click('.ledger-entry-modal__close');
      await clickText('.ledger-entry-footer button', 'Cancel');
      await press('Escape', 'Escape', 27);
      assert.equal(await run(`document.querySelector('.ledger-entry-modal').open`), true);
      await run('driveTest.releaseSave(); driveTest.ledgerSaveGate = null');
      await entryClosed();
      await wait(`driveTest.ledgerDocument().entries.find(({ id }) => id === 'editable').description === 'Edited draft'`);
      await synced();
      await openEdit();
      await enter('.ledger textarea', 'Unsaved before deletion');
      await run(`document.querySelector('.ledger-entry-modal__header button[aria-label="Delete Entry"]').focus()`);
      await click('.ledger-entry-modal__header button[aria-label="Delete Entry"]');
      await wait(`Boolean(document.querySelector('.ledger-entry-modal [role="alertdialog"]'))`);
      assert.equal(await run(`document.activeElement.textContent`), 'Cancel');
      assert.equal(await run(`document.querySelector('.ledger-delete-dialog').matches(':modal')`), true);
      await run(`document.querySelector('.ledger-entry-modal__close').focus()`);
      assert.equal(await run(`document.querySelector('.ledger-delete-dialog').contains(document.activeElement)`), true);
      await clickText('[role="alertdialog"] button', 'Cancel');
      await entryTitle('Edit Entry • Loan');
      assert.equal(await run(`document.querySelector('.ledger textarea').value`), 'Unsaved before deletion');
      assert.equal(await run(`document.activeElement === document.querySelector('.ledger-entry-modal__header button[aria-label="Delete Entry"]')`), true);
      await click('.ledger-entry-modal__header button[aria-label="Delete Entry"]');
      await run('driveTest.failLedgerPut = true');
      await clickText('[role="alertdialog"] button', 'Delete');
      await wait(`Boolean(document.querySelector('[role="alertdialog"] [role="alert"]'))`);
      assert.equal(await run(`document.querySelector('.ledger textarea').value`), 'Unsaved before deletion');
      await run(`driveTest.failLedgerPut = false;
        void (driveTest.ledgerSaveGate = new Promise(resolve => { driveTest.releaseSave = resolve; }));`);
      await clickText('[role="alertdialog"] button', 'Delete');
      await wait(`document.querySelector('[role="alertdialog"]')?.getAttribute('aria-busy') === 'true'`);
      await click('.ledger-entry-modal__close');
      await clickText('.ledger-entry-footer button', 'Cancel');
      assert.equal(await run(`document.querySelector('.ledger-entry-modal').open`), true);
      assert.equal(await run(`Array.from(document.querySelectorAll('[role="alertdialog"] button')).every(button => button.disabled)`), true);
      await run('driveTest.releaseSave(); driveTest.ledgerSaveGate = null');
      await entryClosed();
      await assertUnderlay('Loan');
      await synced();
      assert.equal(await run(`document.querySelector('#ledger-entry-editable') === null`), true);
      assert.equal(await run(`document.activeElement === document.querySelector('.ledger-heading h4')`), true);

      await click('.ledger-heading__back');
      await ledgerTitle('Ledger');
      await openAdd();
      await click('.ledger-account-picker summary');
      await clickText('.ledger-account-picker button', '+ Create account');
      await wait(`document.querySelector('.ledger-dialog')?.open`);
      await enter('.ledger-dialog input[name="name"]', 'Created');
      await run(`const currency = document.querySelector('.ledger-dialog select[name="currency"]');
        currency.value = 'EUR'; currency.dispatchEvent(new Event('change', { bubbles: true }));`);
      await clickText('.ledger-dialog button', 'Save');
      await wait(`document.querySelector('.ledger-dialog') === null`);
      await entryTitle('Add Entry');
      await ledgerTitle('Ledger');
      assert.equal(await run(`document.querySelector('.ledger-account-picker summary').textContent.includes('Created')`), true);
      await setSelect('money_given');
      await enter('.ledger input[name="amount"]', '2');
      await clickText('.ledger-entry-footer button', 'Save');
      await entryClosed();
      await ledgerTitle('Created');
      await synced();
      assert.equal(await run(`document.querySelectorAll('.ledger-table tbody tr, .ledger-entry-block').length`), 1);
      assert.equal(await run(`driveTest.ledgerDocument().entries.find(entry => entry.accountId === driveTest.ledgerDocument().accounts.find(account => account.name === 'Created').id).amountMinor`), 200);
      assert.deepEqual(await run('driveTest.calls'), []);
      assert.deepEqual(await run(storedDocument(ownerKey)), notesBefore);
      await click('.ledger-heading__back');
      await openLedgerAccount('Other');
      assert.equal(await run(`document.querySelector('.ledger .empty-state').textContent`), 'No transactions yet.');
      await openAdd();
      await closeAndCheck();
      await ledgerTitle('Other');
    });
  }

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
    assert.equal(await run('driveTest.ledgerDbOpens'), 0);
    assert.deepEqual(await run('driveTest.ledgerCalls'), []);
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

  await t.test('the development Ledger is local-only and isolated from an authenticated Ledger', async (devTest) => {
    const development = await createServer({
      cacheDir: join(directory, 'vite-development'),
      define: { 'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify('browser-test-client') },
      server: { host: '127.0.0.1', port: 0, ws: false },
    });
    devTest.after(() => development.close());
    await development.listen();
    const url = `http://127.0.0.1:${development.httpServer.address().port}${development.config.base}`;
    await send('Page.navigate', { url });
    await status('Local only');
    assert.equal(await run('driveTest.ledgerDbOpens'), 0);
    await clickText('.scope-switch button', 'Ledger');
    await wait(`document.querySelector('.app-header .sync-status .status-badge')?.textContent.includes('local only')`);
    await clickText('.ledger button', 'Create account');
    await run(`document.querySelector('.ledger-dialog input[name="name"]').focus()`);
    await send('Input.insertText', { text: 'Development only' });
    await run(`
      document.querySelector('.ledger-dialog select[name="currency"]').value = 'EUR';
    `);
    await clickText('.ledger-dialog button', 'Save');
    await ledgerTitle('Development only');
    assert.deepEqual(await run('driveTest.calls'), []);
    assert.deepEqual(await run('driveTest.ledgerCalls'), []);
    await clickText('.scope-switch button', 'Notes');
    await run(`sessionStorage.setItem('test-approved-google-user', 'yes')`);
    await connectFirstTime();
    await clickText('.scope-switch button', 'Ledger');
    await wait(`document.querySelector('.ledger .empty-state')?.textContent.includes('No accounts yet')`);
    assert.deepEqual(await run('driveTest.ledgerCalls'), []);
    await clickText('.scope-switch button', 'Notes');
    await click('[title="Sign out"]');
    await status('Local only');
    await clickText('.scope-switch button', 'Ledger');
    await wait(`document.querySelector('.ledger-accounts')?.textContent.includes('Development only')`);
    assert.deepEqual(await run('driveTest.ledgerCalls'), []);
  });
});
