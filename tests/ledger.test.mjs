import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let server;
let model;
let syncLedger;
let reconcileLedger;
let createGoogleApiService;
let getLedgerOwner;
let searchLedgerEntries;

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, ws: false } });
  [model, { syncLedger, reconcileLedger }, { createGoogleApiService }, { getLedgerOwner }, { searchLedgerEntries }] = await Promise.all([
    server.ssrLoadModule('/src/features/ledger/ledgerModel.ts'),
    server.ssrLoadModule('/src/features/ledger/ledgerSync.ts'),
    server.ssrLoadModule('/src/api/googleApiService.ts'),
    server.ssrLoadModule('/src/features/ledger/ledgerAccess.ts'),
    server.ssrLoadModule('/src/features/ledger/ledgerSearch.ts'),
  ]);
});

after(async () => server?.close());

const OWNER = 'verified-owner';
const openingDate = '2026-01-03';
const accountInput = {
  name: 'Home loan', currency: 'INR', trackedFor: 'Parent',
  counterparty: 'Bank', openingBalance: '-5000000', openingDate,
};
const makeAccount = (input = {}) =>
  model.addLedgerAccount(model.createEmptyLedger(OWNER), { ...accountInput, ...input });
const makeEntry = (document, account, input = {}) => model.addLedgerEntry(document, {
  accountId: account.id, type: 'money_received', amount: '25000', date: '2026-01-10', description: '', ...input,
});

test('Ledger entry search matches notes and account context with navigable owner-scoped results', () => {
  const { document, account } = makeAccount();
  const ledger = makeEntry(document, account, { description: 'January payment' });
  const search = (query) => searchLedgerEntries(ledger, query, 'production/owner', (key) => key, 'en');
  for (const query of [' JANUARY ', 'home LOAN', 'Bank', 'Parent', '2026-01-10', 'INR']) {
    const results = search(query);
    assert.ok(results.some((result) => result.title === 'January payment'), query);
    assert.ok(results.every((result) =>
      result.kind === 'entry' && result.accountId === account.id && result.ownerKey === 'production/owner'));
  }
  assert.deepEqual(search('  '), []);
  assert.deepEqual(search('unmatched'), []);
  assert.deepEqual(searchLedgerEntries(null, 'payment', 'owner', (key) => key, 'en'), []);
  assert.equal(search('January')[0].id, ledger.entries.at(-1).id);
});

const legacyLedger = () => {
  const timestamp = '2026-01-01T10:00:00.000Z';
  const accounts = ['payable', 'receivable'].map((type) => ({
    id: `${type}-account`, name: type, type, currency: 'EUR', trackedFor: 'Me',
    description: 'Legacy account details', createdAt: timestamp, updatedAt: timestamp,
  }));
  const entries = accounts.flatMap(({ id }) => [
    { type: 'opening_balance', amountMinor: 10000, date: '2026-01-01' },
    { type: 'increase', amountMinor: 2000, date: '2026-01-02' },
    { type: 'settlement', amountMinor: 3000, date: '2026-01-03' },
  ].map((entry) => ({
    ...entry, id: `${id}-${entry.type}`, accountId: id, createdAt: timestamp, description: `Notes for ${entry.type}\n`,
  })));
  return { schemaVersion: 1, ownerUserId: OWNER, updatedAt: timestamp, accounts, entries };
};

test('only the matching verified Google owner or signed-out development user is eligible', () => {
  const user = { id: OWNER, emailAddress: 'vsp4994@gmail.com' };
  assert.equal(getLedgerOwner(user, OWNER, 'synced').ownerUserId, OWNER);
  assert.equal(getLedgerOwner(user, 'wrong-owner', 'synced'), null);
  assert.equal(getLedgerOwner({ ...user, emailAddress: 'elsewhere@example.com' }, OWNER, 'synced'), null);
  assert.equal(getLedgerOwner(null, OWNER, 'reauth-required'), null);
  assert.equal(getLedgerOwner(null, null, 'connecting'), null);
  assert.equal(getLedgerOwner(null, null, 'local-only').key, 'development/dev');
  assert.notEqual(getLedgerOwner(user, OWNER, 'synced').key, 'development/dev');
});

test('currencies parse and format exact minor units with their own precision', () => {
  const { parseLedgerAmount, formatLedgerAmount } = model;
  assert.equal(parseLedgerAmount('100.50', 'EUR'), 10050);
  assert.equal(parseLedgerAmount('25.000', 'KWD'), 25000);
  assert.equal(parseLedgerAmount('100', 'JPY'), 100);
  assert.equal(parseLedgerAmount('100.5', 'JPY'), null);
  assert.equal(parseLedgerAmount('10,50', 'EUR'), 1050);
  assert.equal(parseLedgerAmount('-2', 'INR'), null);
  assert.equal(parseLedgerAmount('-2,50', 'INR', { allowSigned: true }), -250);
  assert.equal(parseLedgerAmount('+2', 'INR', { allowSigned: true }), 200);
  assert.equal(parseLedgerAmount('-0', 'INR', { allowSigned: true }), 0);
  assert.equal(parseLedgerAmount('-90071992547409.92', 'EUR', { allowSigned: true }), null);
  assert.equal(parseLedgerAmount('1e3', 'INR'), null);
  assert.equal(parseLedgerAmount('1.000,00', 'EUR'), null);
  assert.equal(parseLedgerAmount('00000000000000000001.03', 'EUR'), 103);
  assert.equal(parseLedgerAmount('10', 'INVALID'), null);
  assert.equal(parseLedgerAmount('90071992547409.91', 'EUR'), Number.MAX_SAFE_INTEGER);
  assert.equal(parseLedgerAmount('90071992547409.92', 'EUR'), null);
  assert.equal(formatLedgerAmount(Number.MAX_SAFE_INTEGER, 'EUR', 'en-GB'), 'EUR\u00a090,071,992,547,409.91');
  assert.match(formatLedgerAmount(-1, 'INR', 'en-IN'), /^-INR\s0\.01$/);
  assert.equal(formatLedgerAmount(Number.MAX_SAFE_INTEGER, 'EUR', 'en-GB', 'symbol'), '€90,071,992,547,409.91');
  assert.equal(formatLedgerAmount(-1, 'INR', 'en-IN', 'symbol'), '-₹0.01');
});

test('new accounts reuse trimmed names case-insensitively without changing older accounts', () => {
  const { account, document } = makeAccount({ counterparty: '  Bank  ', trackedFor: ' Parent ' });
  const legacyDocument = {
    ...document,
    accounts: [...document.accounts, { ...account, id: 'legacy-account', counterparty: ' baNK ', trackedFor: ' PARENT ' }],
  };
  const added = model.addLedgerAccount(legacyDocument, { ...accountInput, counterparty: ' bank ', trackedFor: 'pArEnT' });
  assert.equal(added.account.counterparty, 'Bank');
  assert.equal(added.account.trackedFor, 'Parent');
  assert.deepEqual([...model.getLedgerNames(added.document.accounts, 'counterparty').values()], ['Bank']);
  assert.deepEqual([...model.getLedgerNames(added.document.accounts, 'trackedFor').values()], ['Me', 'Parent']);
  assert.deepEqual(added.document.accounts.slice(0, 2), legacyDocument.accounts);
  const { account: optional } = makeAccount({ counterparty: '  ', trackedFor: ' me ' });
  assert.equal(optional.counterparty, undefined);
  assert.equal(optional.trackedFor, 'Me');
});

test('signed balances and totals use only their own entries, including zero openings', () => {
  const { account, document } = makeAccount();
  const other = model.addLedgerAccount(document, {
    ...accountInput, name: 'Loan to friend', currency: 'EUR', openingBalance: '0',
  });
  assert.equal(other.document.entries.length, 1);
  assert.equal(model.summarizeLedger(other.document)[1].status, 'settled');
  assert.equal(account.trackedFor, 'Parent');
  const withBorrowing = makeEntry(other.document, account, { amount: '0.10' });
  const withRepayment = makeEntry(withBorrowing, account, { type: 'money_given' });
  const withLending = makeEntry(withRepayment, other.account, {
    type: 'money_given', amount: '100.50', date: '2026-01-09',
  });
  const final = makeEntry(withLending, other.account, { amount: '0.30' });
  const [debt, credit] = model.summarizeLedger(final);
  assert.deepEqual([debt.openingBalance, debt.totalGiven, debt.totalReceived, debt.balance, debt.status],
    [-500000000, 2500000, 10, -497500010, 'debt']);
  assert.equal(credit.balance, 10020);
  assert.equal(credit.status, 'credit');
  assert.deepEqual(credit.rows.map(({ effect }) => effect), [10050, -30]);
  assert.ok(credit.rows.every(({ entry }) => entry.accountId === other.account.id));
});

test('backdated entries can cross zero in either direction, while unsafe totals are rejected', () => {
  const { document, account } = makeAccount({ openingBalance: '100' });
  const increased = makeEntry(document, account, { type: 'money_given', amount: '110', date: '2026-01-06' });
  const backdated = makeEntry(increased, account, { amount: '200', date: '2026-01-04' });
  assert.deepEqual(model.summarizeLedger(backdated)[0].rows.map(({ remaining }) => remaining), [10000, -10000, 1000]);
  const settled = makeEntry(backdated, account, { amount: '10' });
  assert.equal(model.summarizeLedger(settled)[0].status, 'settled');
  assert.throws(() => makeEntry(increased, account, { amount: '0' }), /positive amount/);
  assert.throws(() => makeEntry(increased, account, { amount: '-1' }), /positive amount/);
  assert.throws(() => makeEntry(increased, account, { amount: '1', date: '2026-02-29' }), /valid date/);
  assert.throws(() => makeEntry(increased, account, { amount: '90071992547409.91', type: 'money_given' }), /supported amount/);
  const debt = makeAccount({ openingBalance: '-100' });
  assert.throws(() => makeEntry(debt.document, debt.account, { amount: '90071992547409.91' }), /supported amount/);
  const createdAt = new Date().toISOString();
  assert.deepEqual(model.calculateLedgerBalance([
    { id: 'b', date: openingDate, createdAt, type: 'money_given', amountMinor: 5 },
    { id: 'a', date: openingDate, createdAt, type: 'money_received', amountMinor: 10 },
  ]).rows.map(({ entry }) => entry.id), ['a', 'b']);
});

test('Ledger home balances net accounts in the same currency without mixing currencies or losing precision', () => {
  const { document } = makeAccount({ currency: 'EUR', openingBalance: '90071992547409.91' });
  const second = model.addLedgerAccount(document, { ...accountInput, currency: 'EUR', openingBalance: '0.02' });
  const third = model.addLedgerAccount(second.document, { ...accountInput, currency: 'EUR', openingBalance: '-0.01' });
  const fourth = model.addLedgerAccount(third.document, { ...accountInput, currency: 'INR', openingBalance: '-100' });
  const balances = model.summarizeLedgerBalances(model.summarizeLedger(fourth.document));
  assert.deepEqual(balances, [
    { currency: 'EUR', amount: 9007199254740992n },
    { currency: 'INR', amount: -10000n },
  ]);
  assert.equal(model.formatLedgerAmount(balances[0].amount, 'EUR', 'en-GB'), 'EUR\u00a090,071,992,547,409.92');
  assert.deepEqual(model.summarizeLedgerBalances([]), []);
});

test('schema dispatch rejects unsupported versions, wrong owners, orphan entries and duplicates', () => {
  const { document } = makeAccount();
  const migrate = (input) => model.migrateLedgerDocument(input, OWNER);
  assert.deepEqual(migrate(JSON.parse(JSON.stringify(document))), document);
  assert.throws(() => migrate({ ...document, schemaVersion: 3 }), /unsupported/);
  assert.throws(() => migrate({ ...document, ownerUserId: 'other' }), /different account/);
  assert.throws(() => migrate({ ...document, accounts: [] }), /unknown account/);
  assert.throws(() => migrate({ ...document, entries: [...document.entries, ...document.entries] }), /duplicate IDs/);
  assert.throws(() => migrate({ ...document, entries: [{ ...document.entries[0], amountMinor: 0.1 }] }), /invalid/);
  assert.throws(() => migrate({ ...document, entries: [{ ...document.entries[0], type: 'unknown' }] }), /invalid/);
  assert.throws(() => migrate({ ...document, entries: [{ ...document.entries[0], type: 'money_received' }] }), /invalid/);
});

test('schema 1 migration preserves every transaction and its financial meaning', () => {
  const legacy = legacyLedger();
  const migrated = model.migrateLedgerDocument(legacy, OWNER);
  assert.equal(migrated.schemaVersion, 2);
  assert.deepEqual(migrated.accounts.map(({ id }) => id), legacy.accounts.map(({ id }) => id));
  assert.ok(migrated.accounts.every((account) => !('type' in account) && !('description' in account)));
  assert.deepEqual(migrated.entries.map(({ type, amountMinor }) => [type, amountMinor]), [
    ['opening_balance', -10000], ['money_received', 2000], ['money_given', 3000],
    ['opening_balance', 10000], ['money_given', 2000], ['money_received', 3000],
  ]);
  const unchanged = ({ id, accountId, date, createdAt, description }) => ({ id, accountId, date, createdAt, description });
  assert.deepEqual(migrated.entries.map(unchanged), legacy.entries.map(unchanged));
  assert.deepEqual(model.summarizeLedger(migrated).map(({ balance }) => balance), [-9000, 9000]);
  assert.deepEqual(model.migrateLedgerDocument(migrated, OWNER), migrated);
  assert.throws(() => model.migrateLedgerDocument({ ...legacy, accounts: [] }, OWNER), /unknown account/);
  assert.throws(() => model.migrateLedgerDocument({ ...legacy, entries: [
    { ...legacy.entries[0], amountMinor: -10000 },
  ] }, OWNER), /invalid/);
});

test('editing accounts preserves identity, rejects stale forms and locks used currency', () => {
  const { account, document } = makeAccount({ openingBalance: '' });
  const edit = { ...accountInput, name: 'Updated account', currency: 'EUR' };
  const updated = model.updateLedgerAccount(document, account, edit);
  assert.equal(updated.accounts[0].name, 'Updated account');
  assert.equal(updated.accounts[0].currency, 'EUR');
  assert.equal(updated.accounts[0].id, account.id);
  assert.equal(updated.accounts[0].createdAt, account.createdAt);
  assert.equal(model.updateLedgerAccount(updated, updated.accounts[0], edit), updated);
  assert.throws(() => model.updateLedgerAccount(updated, account, edit), /changed while you were editing/);
  const funded = makeAccount();
  assert.throws(() => model.updateLedgerAccount(funded.document, funded.account, edit), /Currency cannot change/);
});

test('editing entries preserves identity and revalidates the full chronological balance', () => {
  const { account, document } = makeAccount({ openingBalance: '100' });
  const settled = makeEntry(document, account, { amount: '60' });
  const [opening, settlement] = settled.entries;
  const edit = { type: 'opening_balance', amount: '70.25', date: opening.date, description: '' };
  const updated = model.updateLedgerEntry(settled, opening, edit);
  assert.equal(updated.entries[0].id, opening.id);
  assert.equal(updated.entries[0].createdAt, opening.createdAt);
  assert.equal(model.editableLedgerAmount(updated.entries[0].amountMinor, 'INR'), '70.25');
  assert.equal(model.summarizeLedger(updated)[0].balance, 1025);
  assert.throws(() => model.updateLedgerEntry(updated, opening, edit), /changed while you were editing/);
  assert.throws(() => model.updateLedgerEntry(settled, opening, { ...edit, type: 'money_given' }), /opening balance type/);
  const signed = model.updateLedgerEntry(settled, opening, { ...edit, amount: '-50' });
  assert.equal(model.editableLedgerAmount(signed.entries[0].amountMinor, 'INR'), '-50.00');
  assert.equal(model.summarizeLedger(signed)[0].balance, -11000);
  const backdated = model.updateLedgerEntry(settled, settlement, { ...edit, type: 'money_received', date: '2026-01-02' });
  assert.equal(model.summarizeLedger(backdated)[0].rows[0].remaining, -7025);
  const reversed = model.updateLedgerEntry(settled, settlement, { ...edit, type: 'money_given', amount: '60' });
  assert.equal(model.summarizeLedger(reversed)[0].balance, 16000);
});

test('deleting an entry recalculates its balance and deleting an account removes only its own entries', () => {
  const { account, document } = makeAccount({ openingBalance: '100' });
  const withPayment = makeEntry(document, account, { amount: '40' });
  const other = model.addLedgerAccount(withPayment, { ...accountInput, name: 'Other account' });
  const payment = withPayment.entries[1];
  const afterEntry = model.deleteLedgerItem(other.document, { kind: 'entry', entry: payment });
  assert.equal(model.summarizeLedger(afterEntry)[0].balance, 10000);
  assert.throws(() => model.deleteLedgerItem(afterEntry, { kind: 'entry', entry: payment }), /changed before/);
  assert.throws(() => model.deleteLedgerItem(other.document, {
    kind: 'account', account, entries: [withPayment.entries[0]],
  }), /changed before/);
  const afterAccount = model.deleteLedgerItem(other.document, { kind: 'account', account, entries: withPayment.entries });
  assert.deepEqual(afterAccount.accounts, [other.account]);
  assert.deepEqual(afterAccount.entries, [other.document.entries.at(-1)]);
});

const FILE_ID = 'ledger-file';
const file = (version) => ({ id: FILE_ID, version: String(version) });
const snapshot = (document, remoteFile = null) => ({ document, revision: 'local-revision', isDirty: true, remoteFile });

const mockLedgerDrive = (t, { document = null, listings = [] } = {}) => {
  const calls = [];
  let version = document ? 1 : 0;
  let remoteDocument = document;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const request = new URL(url);
    const method = init.method ?? 'GET';
    calls.push({ method, request });
    if (method === 'POST' || method === 'PATCH') {
      const body = await init.body.text();
      const [, metadata, payload] = body.split('Content-Type: application/json; charset=UTF-8\r\n\r\n');
      assert.equal(JSON.parse(metadata.split('\r\n--')[0]).name, 'ledger.json');
      if (method === 'POST') assert.deepEqual(JSON.parse(metadata.split('\r\n--')[0]).parents, ['appDataFolder']);
      remoteDocument = JSON.parse(payload.split('\r\n--')[0]);
      return Response.json(file(++version));
    }
    if (request.searchParams.get('alt') === 'media') {
      assert.ok(request.pathname.endsWith(`/${FILE_ID}`));
      return Response.json(remoteDocument);
    }
    assert.match(request.searchParams.get('q'), /name = 'ledger\.json'.*appDataFolder/);
    assert.equal(request.searchParams.get('spaces'), 'appDataFolder');
    const listing = listings.shift();
    if (typeof listing === 'number') return new Response(null, { status: listing });
    return Response.json(listing ?? { files: version ? [file(version)] : [] });
  });
  const api = createGoogleApiService({ getAccessToken: () => 'verified-token', onUnauthorized: () => {} });
  return { calls, run: (local) => syncLedger(api, local, new AbortController().signal) };
};

test('first sync creates only a confirmed-missing ledger.json in private app data', async (t) => {
  const { run, calls } = mockLedgerDrive(t);
  const { document } = makeAccount();
  const result = await run(snapshot(document));
  assert.deepEqual(result.document, document);
  assert.deepEqual(result.remoteFile, file(1));
  assert.deepEqual(calls.map(({ method }) => method), ['GET', 'GET', 'POST', 'GET']);
});

test('an existing file loads instead of uploading an empty placeholder; append-only edits can sync', async (t) => {
  const { document, account } = makeAccount();
  const { run, calls } = mockLedgerDrive(t, { document });
  const result = await run(snapshot(model.createEmptyLedger(OWNER)));
  assert.deepEqual(result.document, document);
  assert.ok(calls.every(({ method }) => method === 'GET'));
  const edited = makeEntry(document, account);
  const update = await run(snapshot(edited, file(1)));
  assert.equal(update.document.entries.length, 2);
  assert.deepEqual(update.remoteFile, file(2));
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 1);
});

test('independent edits merge from a common base and a newer local edit can rebase after upload', async (t) => {
  const { document, account } = makeAccount({ openingBalance: '100' });
  const remote = makeEntry(document, account, { amount: '25', description: 'Recorded on another device' });
  const local = model.updateLedgerAccount(document, account, { ...accountInput, name: 'Updated account' });
  const { run, calls } = mockLedgerDrive(t, { document: remote });
  const update = await run({ ...snapshot(local, file(0)), syncBase: document });
  assert.equal(update.document.accounts[0].name, 'Updated account');
  assert.equal(model.summarizeLedger(update.document)[0].balance, 7500);
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 1);
  const newer = model.updateLedgerAccount(local, local.accounts[0], { ...accountInput, name: 'Newer edit' });
  const rebased = reconcileLedger(newer, update.document, local);
  assert.equal(rebased.accounts[0].name, 'Newer edit');
  assert.deepEqual(rebased.entries, remote.entries);
});

test('conflicting row edits and currency changes concurrent with new entries cannot upload', async (t) => {
  const { document, account } = makeAccount({ openingBalance: '' });
  const local = model.updateLedgerAccount(document, account, { ...accountInput, name: 'Local' });
  const remote = model.updateLedgerAccount(document, account, { ...accountInput, name: 'Remote' });
  const { run, calls } = mockLedgerDrive(t, { document: remote });
  await assert.rejects(run({ ...snapshot(local, file(0)), syncBase: document }), /Local data was kept/);
  assert.ok(calls.every(({ method }) => method === 'GET'));
  const changedCurrency = model.updateLedgerAccount(document, account, { ...accountInput, currency: 'EUR' });
  const funded = makeEntry(document, account, { type: 'money_given' });
  assert.throws(() => reconcileLedger(changedCurrency, funded, document), /Local data was kept/);
});

test('unconfirmed results, duplicate files, and missing known files never authorize creation', async (t) => {
  const { document } = makeAccount();
  const { run, calls } = mockLedgerDrive(t, { listings: [
    401, 403, { unexpected: [] }, { files: [], incompleteSearch: true },
    { files: [file(1)], nextPageToken: 'next' }, { files: [{ ...file(1), id: 'duplicate' }] },
    { files: [] },
  ] });
  for (let attempt = 0; attempt < 5; attempt++) await assert.rejects(run(snapshot(document)));
  await assert.rejects(run(snapshot(document, file(1))), /Local data was kept/);
  assert.deepEqual(calls.map(({ method }) => method), Array(7).fill('GET'));
});

test('a Drive revision change during reconciliation prevents an upload', async (t) => {
  const { document, account } = makeAccount();
  const { run, calls } = mockLedgerDrive(t, { document, listings: [{ files: [file(1)] }, { files: [file(2)] }] });
  await assert.rejects(run(snapshot(makeEntry(document, account), file(1))), /Local data was kept/);
  assert.ok(calls.every(({ method }) => method === 'GET'));
});

test('retry after an unconfirmed creation reconciles the saved content without creating a duplicate', async (t) => {
  const { document } = makeAccount();
  const { run, calls } = mockLedgerDrive(t, { listings: [{ files: [] }, { files: [] }, 503] });
  const local = snapshot(document);
  await assert.rejects(run(local), /503/);
  const result = await run(local);
  assert.deepEqual(result.document, document);
  assert.equal(calls.filter(({ method }) => method === 'POST').length, 1);
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 0);
});

test('invalid or unsupported remote content is never overwritten', async (t) => {
  const { document } = makeAccount();
  const { run, calls } = mockLedgerDrive(t, { document: { ...document, schemaVersion: 3 } });
  await assert.rejects(run(snapshot(document)), /unsupported schema version/);
  assert.ok(calls.every(({ method }) => method === 'GET'));
});

test('two receipts can merge and cross zero without a conflict', async (t) => {
  const { document, account } = makeAccount({ openingBalance: '100' });
  const remote = makeEntry(document, account, { amount: '60' });
  const local = makeEntry(document, account, { amount: '70' });
  const { run, calls } = mockLedgerDrive(t, { document: remote });
  const merged = await run(snapshot(local, file(1)));
  assert.equal(model.summarizeLedger(merged.document)[0].balance, -3000);
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 1);
});

test('sync upgrades a schema 1 Drive file and preserves pending local edits', async (t) => {
  const legacy = legacyLedger();
  const syncBase = model.migrateLedgerDocument(legacy, OWNER);
  const added = makeEntry(syncBase, syncBase.accounts[0], { type: 'money_given', amount: '200' });
  const { run, calls } = mockLedgerDrive(t, { document: legacy });
  const result = await run({ ...snapshot(added, file(1)), syncBase });
  assert.equal(result.document.schemaVersion, 2);
  assert.equal(model.summarizeLedger(result.document)[0].balance, 11000);
  assert.equal(result.document.entries.length, legacy.entries.length + 1);
  assert.deepEqual(result.remoteFile, file(2));
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 1);
});

test('confirmed deletions propagate through Drive and are not restored by another client', async (t) => {
  const { account, document } = makeAccount({ openingBalance: '100' });
  const other = model.addLedgerAccount(document, { ...accountInput, name: 'Other' });
  const local = model.deleteLedgerItem(other.document, { kind: 'account', account, entries: document.entries });
  const { run, calls } = mockLedgerDrive(t, { document: other.document });
  const uploaded = await run({ ...snapshot(local, file(1)), syncBase: other.document });
  assert.deepEqual(uploaded.document.accounts, [other.account]);
  assert.deepEqual(uploaded.document.entries, [other.document.entries.at(-1)]);
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 1);
  const untouchedDevice = await run({ ...snapshot(other.document, file(1)), isDirty: false });
  assert.deepEqual(untouchedDevice.document, uploaded.document);
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 1);
});

test('retry does not resurrect an entry deleted before its first upload was acknowledged', async (t) => {
  const { document } = makeAccount({ openingBalance: '100' });
  const entry = document.entries[0];
  const local = model.deleteLedgerItem(document, { kind: 'entry', entry });
  const { run, calls } = mockLedgerDrive(t, { document });
  const result = await run({
    ...snapshot(local),
    pendingDeletions: { accounts: [], entries: [entry] },
  });
  assert.deepEqual(result.document.entries, []);
  assert.equal(calls.filter(({ method }) => method === 'PATCH').length, 1);
});

test('deletion conflicts keep concurrent edits and new entries from being discarded', () => {
  const { account, document } = makeAccount({ openingBalance: '100' });
  const entry = document.entries[0];
  const withoutEntry = model.deleteLedgerItem(document, { kind: 'entry', entry });
  const updatedEntry = model.updateLedgerEntry(document, entry, {
    type: 'opening_balance', amount: '120', date: entry.date, description: '',
  });
  assert.throws(() => reconcileLedger(withoutEntry, updatedEntry, document), /Local data was kept/);
  assert.throws(() => reconcileLedger(updatedEntry, withoutEntry, document), /Local data was kept/);
  assert.throws(() => reconcileLedger(withoutEntry, updatedEntry, undefined, {
    accounts: [], entries: [entry],
  }), /Local data was kept/);
  const withoutAccount = model.deleteLedgerItem(document, { kind: 'account', account, entries: [entry] });
  const addedEntry = makeEntry(document, account, { amount: '10' });
  assert.throws(() => reconcileLedger(withoutAccount, addedEntry, document), /Local data was kept/);
  const changedCurrency = model.updateLedgerAccount(withoutEntry, account, { ...accountInput, currency: 'EUR' });
  assert.equal(reconcileLedger(changedCurrency, document, document).accounts[0].currency, 'EUR');
});
