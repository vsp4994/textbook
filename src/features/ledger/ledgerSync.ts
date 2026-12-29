import type { GoogleApiService } from '../../api/googleApiService';
import {
  isLedgerRecord, isLegacyLedgerDocument, LedgerError, ledgerRowsMatch, migrateLedgerDocument,
  type LedgerDeletedRows, type LedgerDocument,
} from './ledgerModel';
import { isLedgerRemoteFile, type LedgerRemoteFile, type LedgerSnapshot } from './ledgerStorage';

const DRIVE_FILE_NAME = 'ledger.json';
const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOADS = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FIELDS = 'id,version';
const CONFLICT = 'Ledger changed in Google Drive or has conflicting copies. Local data was kept. Retry after resolving the Drive conflict.';

interface LedgerFilePage {
  files: LedgerRemoteFile[];
  nextPageToken?: string;
  incompleteSearch?: boolean;
}

const isFilePage = (value: unknown): value is LedgerFilePage =>
  isLedgerRecord(value) && Array.isArray(value.files) && value.files.every(isLedgerRemoteFile) &&
  (value.nextPageToken === undefined || (typeof value.nextPageToken === 'string' && value.nextPageToken.length > 0)) &&
  (value.incompleteSearch === undefined || typeof value.incompleteSearch === 'boolean');

const sameFile = (a: LedgerRemoteFile, b: LedgerRemoteFile | null): boolean =>
  a.id === b?.id && a.version === b.version;

const sharedRemoteRows = <T extends { id: string }>(remote: readonly T[], local: readonly T[]): T[] => {
  const localIds = new Set(local.map(({ id }) => id));
  return remote.filter(({ id }) => localIds.has(id));
};

const reconcileRows = <T extends { id: string }>(
  remote: readonly T[], local: readonly T[], base: readonly T[], pendingDeletions: readonly T[],
): T[] => {
  const remoteById = new Map(remote.map((row) => [row.id, row]));
  const localById = new Map(local.map((row) => [row.id, row]));
  const baseById = new Map(base.map((row) => [row.id, row]));
  const deletedById = new Map(pendingDeletions.map((row) => [row.id, row]));
  const rows: T[] = [];
  for (const id of new Set([...remoteById.keys(), ...localById.keys()])) {
    const localRow = localById.get(id);
    const remoteRow = remoteById.get(id);
    const original = baseById.get(id);
    if (!localRow || !remoteRow) {
      const remaining = localRow ?? remoteRow;
      if (!remaining) continue;

      const deleted = deletedById.get(id);
      if (!original && !deleted) {
        rows.push(remaining);
        continue;
      }
      // The surviving row must match what was confirmed for deletion or the last
      // common revision. A concurrent edit must not be discarded silently.
      if (original && ledgerRowsMatch(original, remaining) || deleted && ledgerRowsMatch(deleted, remaining)) continue;
      throw new LedgerError(CONFLICT);
    }
    if (ledgerRowsMatch(localRow, remoteRow) || original && ledgerRowsMatch(localRow, original)) {
      rows.push(remoteRow);
      continue;
    }
    if (original && ledgerRowsMatch(remoteRow, original)) {
      rows.push(localRow);
      continue;
    }
    throw new LedgerError(CONFLICT);
  }
  return rows;
};

export const reconcileLedger = (
  local: LedgerDocument, remote: LedgerDocument,
  base?: Pick<LedgerDocument, 'accounts' | 'entries'>, pendingDeletions?: LedgerDeletedRows,
): LedgerDocument => {
  const accounts = reconcileRows(remote.accounts, local.accounts, base?.accounts ?? [], pendingDeletions?.accounts ?? []);
  const entries = reconcileRows(remote.entries, local.entries, base?.entries ?? [], pendingDeletions?.entries ?? []);
  const needsUpload = accounts.length !== remote.accounts.length || entries.length !== remote.entries.length ||
    accounts.some((row, index) => !ledgerRowsMatch(row, remote.accounts[index])) ||
    entries.some((row, index) => !ledgerRowsMatch(row, remote.entries[index]));
  const currencies = new Map(accounts.map(({ id, currency }) => [id, currency]));
  const entryIds = new Set(entries.map(({ id }) => id));
  for (const source of [local, remote]) {
    const sourceCurrencies = new Map(source.accounts.map(({ id, currency }) => [id, currency]));
    if (source.entries.some(({ id, accountId }) =>
      entryIds.has(id) && currencies.get(accountId) !== sourceCurrencies.get(accountId))) {
      throw new LedgerError(CONFLICT);
    }
  }
  if (!needsUpload) return remote;
  try {
    return migrateLedgerDocument({ ...remote, updatedAt: new Date().toISOString(), accounts, entries }, local.ownerUserId);
  } catch (error: unknown) {
    if (!(error instanceof LedgerError)) throw error;
    // Individually valid changes can exceed numeric limits when combined.
    throw new LedgerError(CONFLICT);
  }
};

export const findLedgerFile = async (api: GoogleApiService, signal: AbortSignal): Promise<LedgerRemoteFile | null> => {
  const params = new URLSearchParams({
    q: `name = '${DRIVE_FILE_NAME}' and 'appDataFolder' in parents and trashed = false`,
    spaces: 'appDataFolder',
    fields: `nextPageToken,incompleteSearch,files(${DRIVE_FIELDS})`,
  });
  const seenTokens = new Set<string>();
  let file: LedgerRemoteFile | null = null;
  let nextPageToken: string | undefined;
  do {
    signal.throwIfAborted();
    if (nextPageToken) params.set('pageToken', nextPageToken);
    const page = await api.requestJson(`${DRIVE_FILES}?${params}`, { signal }, isFilePage);
    if (page.incompleteSearch || page.files.length > 1 || (file && page.files.length)) {
      throw new LedgerError(CONFLICT);
    }
    file ??= page.files[0] ?? null;
    nextPageToken = page.nextPageToken;
    if (nextPageToken) {
      if (seenTokens.has(nextPageToken)) throw new LedgerError(CONFLICT);
      seenTokens.add(nextPageToken);
    }
  } while (nextPageToken);
  return file;
};

export const syncLedger = async (api: GoogleApiService, snapshot: LedgerSnapshot, signal: AbortSignal) => {
  const local = snapshot.document;
  const lookup = () => findLedgerFile(api, signal);
  const upload = (document: LedgerDocument, file: LedgerRemoteFile | null): Promise<LedgerRemoteFile> => {
    signal.throwIfAborted();
    const boundary = `ledger_${crypto.randomUUID()}`;
    const headers = { 'Content-Type': `multipart/related; boundary=${boundary}` };
    const metadata = file ? { name: DRIVE_FILE_NAME } : { name: DRIVE_FILE_NAME, parents: ['appDataFolder'] };
    const partHeader = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`;
    const body = new Blob([partHeader, JSON.stringify(metadata), '\r\n', partHeader,
      JSON.stringify(document), `\r\n--${boundary}--\r\n`]);
    const path = file ? `/${encodeURIComponent(file.id)}` : '';
    return api.requestJson(`${DRIVE_UPLOADS}${path}?uploadType=multipart&fields=${DRIVE_FIELDS}`, {
      method: file ? 'PATCH' : 'POST',
      headers,
      body,
      signal,
    }, isLedgerRemoteFile);
  };

  const file = await lookup();
  if (snapshot.remoteFile && snapshot.remoteFile.id !== file?.id) throw new LedgerError(CONFLICT);
  if (file && !snapshot.isDirty && sameFile(file, snapshot.remoteFile)) {
    return { document: local, remoteFile: file };
  }

  let document = local;
  let needsUpload = true;
  if (file) {
    signal.throwIfAborted();
    const response = await api.request(`${DRIVE_FILES}/${encodeURIComponent(file.id)}?alt=media`, { signal });
    const raw: unknown = await response.json();
    const remote = migrateLedgerDocument(raw, local.ownerUserId);
    // Older snapshots have no base. The exact known revision is an equivalent
    // baseline; a clean snapshot is also safe to use as its own baseline.
    const matchesKnownRevision = sameFile(file, snapshot.remoteFile);
    if (snapshot.isDirty && snapshot.remoteFile && !matchesKnownRevision && !snapshot.syncBase) {
      throw new LedgerError(CONFLICT);
    }
    // At a known revision the remote values can anchor edits to shared rows,
    // but absence on the local side is not evidence of deletion without a base.
    const sharedBase = matchesKnownRevision ? {
      accounts: sharedRemoteRows(remote.accounts, local.accounts),
      entries: sharedRemoteRows(remote.entries, local.entries),
    } : undefined;
    const base = snapshot.syncBase ?? (!snapshot.isDirty ? local : sharedBase);
    document = reconcileLedger(local, remote, base, snapshot.pendingDeletions);
    needsUpload = document !== remote || isLegacyLedgerDocument(raw);
  }

  // Drive does not document an atomic revision precondition for this upload.
  // Check again before writing and only acknowledge an unambiguous result.
  const confirmed = await lookup();
  if (file ? !sameFile(file, confirmed) : confirmed !== null) throw new LedgerError(CONFLICT);
  if (!needsUpload && file) return { document, remoteFile: file };

  const uploaded = await upload(document, file);
  if ((file && uploaded.id !== file.id) || !sameFile(uploaded, await lookup())) {
    throw new LedgerError(CONFLICT);
  }
  return { document, remoteFile: uploaded };
};
