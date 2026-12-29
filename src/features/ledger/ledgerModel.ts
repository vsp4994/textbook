import { generateUUID } from '../../utils/uuid';

export type LedgerAccountStatus = 'credit' | 'debt' | 'settled';
export type LedgerEntryType = 'opening_balance' | 'money_given' | 'money_received';
export type NewLedgerEntryType = Exclude<LedgerEntryType, 'opening_balance'>;

export interface LedgerAccount {
  id: string;
  name: string;
  counterparty?: string;
  trackedFor: string;
  currency: string;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerEntry {
  id: string;
  accountId: string;
  type: LedgerEntryType;
  // Only an opening balance carries its own sign; other entries store a positive magnitude.
  amountMinor: number;
  date: string;
  description?: string;
  createdAt: string;
}

export type LedgerDeletion =
  | { kind: 'account'; account: LedgerAccount; entries: readonly LedgerEntry[] }
  | { kind: 'entry'; entry: LedgerEntry };

export interface LedgerDeletedRows {
  accounts: readonly LedgerAccount[];
  entries: readonly LedgerEntry[];
}

const LEDGER_SCHEMA_VERSION = 2;
const LEGACY_LEDGER_SCHEMA_VERSION = 1;

export interface LedgerDocument {
  schemaVersion: typeof LEDGER_SCHEMA_VERSION;
  ownerUserId: string;
  updatedAt: string;
  accounts: LedgerAccount[];
  entries: LedgerEntry[];
}

export interface LedgerAccountFields {
  name: string;
  counterparty: string;
  trackedFor: string;
  currency: string;
}

export interface LedgerAccountInput extends LedgerAccountFields {
  openingBalance: string;
  openingDate: string;
}

export interface LedgerEntryFields {
  type: LedgerEntryType;
  amount: string;
  date: string;
  description: string;
}

export interface LedgerEntryInput extends LedgerEntryFields {
  accountId: string;
  type: NewLedgerEntryType;
}

export class LedgerError extends Error {}

// Offer only EUR and INR for now. Keep the full set for previously saved accounts.
export const LEDGER_ACCOUNT_CURRENCIES = ['EUR', 'INR'] as const;
const MINOR_UNITS_PER_CURRENCY = new Map(Intl.supportedValuesOf('currency').map((currency) => [
  currency,
  new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits,
]));
const MAX_MINOR = BigInt(Number.MAX_SAFE_INTEGER);

export const parseLedgerAmount = (
  amount: string, currency: string, { allowSigned = false } = {},
): number | null => {
  const precision = MINOR_UNITS_PER_CURRENCY.get(currency);
  const parts = /^([+-]?)(\d+)(?:[.,](\d+))?$/.exec(amount.trim());
  if (precision === undefined || !parts || (!allowSigned && parts[1])) return null;
  const [, sign, integer, decimal] = parts;
  const whole = integer.replace(/^0+(?=\d)/, '');
  const fraction = decimal ?? '';
  if (whole.length > MAX_MINOR.toString().length || fraction.length > precision) return null;
  const minor = BigInt(whole + fraction.padEnd(precision, '0'));
  return minor <= MAX_MINOR ? Number(sign === '-' ? -minor : minor) : null;
};

export const editableLedgerAmount = (minor: number, currency: string): string => {
  const precision = MINOR_UNITS_PER_CURRENCY.get(currency) ?? 0;
  const digits = String(Math.abs(minor)).padStart(precision + 1, '0');
  const sign = minor < 0 ? '-' : '';
  if (!precision) return `${sign}${digits}`;
  return `${sign}${digits.slice(0, -precision)}.${digits.slice(-precision)}`;
};

export const formatLedgerAmount = (
  minor: number | bigint, currency: string, locale: string, currencyDisplay: 'code' | 'symbol' = 'code',
): string => {
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay });
  const precision = formatter.resolvedOptions().maximumFractionDigits ?? 0;
  const scale = 10n ** BigInt(precision);
  const signedMinor = BigInt(minor);
  const isNegative = signedMinor < 0n;
  const magnitude = isNegative ? -signedMinor : signedMinor;
  const major = magnitude / scale;
  const fraction = (magnitude % scale).toString().padStart(precision, '0');
  const localizedDigits = new Intl.NumberFormat(locale, { useGrouping: false });
  // Format the integer and fraction separately so even the largest safe minor
  // amount keeps every digit. Use negative zero to show a sub-unit debit.
  const signedMajor = isNegative ? (major === 0n ? -0 : -major) : major;
  return formatter.formatToParts(signedMajor).map((part) =>
    part.type === 'fraction'
      ? [...fraction].map((digit) => localizedDigits.format(Number(digit))).join('')
      : part.value
  ).join('');
};

export const localLedgerDate = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const isTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === (value.length === 20 ? value.replace('Z', '.000Z') : value);

const compareText = (a: string, b: string): number => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

export const calculateLedgerBalance = (entries: readonly LedgerEntry[]) => {
  const sortedEntries = [...entries].sort((a, b) =>
    compareText(a.date, b.date) ||
    Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
    Number(b.type === 'opening_balance') - Number(a.type === 'opening_balance') ||
    compareText(a.id, b.id)
  );
  let balance = 0;
  let openingBalance = 0;
  let totalGiven = 0;
  let totalReceived = 0;
  const rows = sortedEntries.map((entry) => {
    const isOpeningBalance = entry.type === 'opening_balance';
    if (!Number.isSafeInteger(entry.amountMinor) || (isOpeningBalance ? entry.amountMinor === 0 : entry.amountMinor <= 0)) {
      throw new LedgerError('Transaction amounts must be valid safe integers in minor units.');
    }
    if (isOpeningBalance) {
      if (openingBalance !== 0) throw new LedgerError('An account can only have one opening balance.');
      openingBalance = entry.amountMinor;
    }

    const effect = entry.type === 'money_received' ? -entry.amountMinor : entry.amountMinor;
    balance += effect;
    if (entry.type === 'money_given') totalGiven += entry.amountMinor;
    if (entry.type === 'money_received') totalReceived += entry.amountMinor;
    if (![balance, totalGiven, totalReceived].every(Number.isSafeInteger)) {
      throw new LedgerError('The account totals exceed the supported amount.');
    }
    return { entry, effect, remaining: balance };
  });
  const status: LedgerAccountStatus = balance > 0 ? 'credit' : balance < 0 ? 'debt' : 'settled';
  return { balance, openingBalance, totalGiven, totalReceived, status, rows };
};

export const summarizeLedger = (document: LedgerDocument) => {
  const byAccount = new Map<string, LedgerEntry[]>(document.accounts.map(({ id }) => [id, []]));
  for (const entry of document.entries) byAccount.get(entry.accountId)?.push(entry);
  return document.accounts.map((account) => ({
    account,
    ...calculateLedgerBalance(byAccount.get(account.id) ?? []),
  }));
};

export const summarizeLedgerBalances = (accounts: Readonly<ReturnType<typeof summarizeLedger>>) => {
  const byCurrency = new Map<string, bigint>();
  for (const { account: { currency }, balance } of accounts) {
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0n) + BigInt(balance));
  }
  return [...byCurrency].map(([currency, amount]) => ({ currency, amount }));
};

export const isLedgerRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonemptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';

export const isNewLedgerEntryType = (value: unknown): value is NewLedgerEntryType =>
  value === 'money_given' || value === 'money_received';

const hasAccountFields = (value: unknown): value is LedgerAccount =>
  isLedgerRecord(value) && isNonemptyString(value.id) && isNonemptyString(value.name) &&
  isNonemptyString(value.trackedFor) &&
  typeof value.currency === 'string' && MINOR_UNITS_PER_CURRENCY.has(value.currency) &&
  isOptionalString(value.counterparty) &&
  isTimestamp(value.createdAt) && isTimestamp(value.updatedAt);

export const isLedgerAccount = (value: unknown): value is LedgerAccount =>
  hasAccountFields(value) && !('type' in value) && !('description' in value);

const hasEntryFields = (value: unknown): value is Omit<LedgerEntry, 'type'> =>
  isLedgerRecord(value) && isNonemptyString(value.id) && isNonemptyString(value.accountId) &&
  Number.isSafeInteger(value.amountMinor) &&
  isDate(value.date) && isTimestamp(value.createdAt) && isOptionalString(value.description);

export const isLedgerEntry = (value: unknown): value is LedgerEntry =>
  hasEntryFields(value) && 'type' in value &&
  (value.type === 'opening_balance' ? value.amountMinor !== 0 : isNewLedgerEntryType(value.type) && value.amountMinor > 0);

export const isLegacyLedgerDocument = (value: unknown): boolean =>
  isLedgerRecord(value) && value.schemaVersion === LEGACY_LEDGER_SCHEMA_VERSION;

const isLegacyAccount = (value: unknown): value is LedgerAccount & { type: 'payable' | 'receivable' } =>
  hasAccountFields(value) && 'type' in value && (value.type === 'payable' || value.type === 'receivable') &&
  (!('description' in value) || isOptionalString(value.description));

const isLegacyEntry = (value: unknown): value is Omit<LedgerEntry, 'type'> & {
  type: 'opening_balance' | 'increase' | 'settlement';
} =>
  hasEntryFields(value) && value.amountMinor > 0 && 'type' in value &&
  (value.type === 'opening_balance' || value.type === 'increase' || value.type === 'settlement');

const migrateLegacyRows = (accounts: unknown, entries: unknown): Pick<LedgerDocument, 'accounts' | 'entries'> => {
  if (!Array.isArray(accounts) || !accounts.every(isLegacyAccount) ||
      !Array.isArray(entries) || !entries.every(isLegacyEntry)) {
    throw new LedgerError('The Ledger document is invalid.');
  }
  const types = new Map(accounts.map(({ id, type }) => [id, type]));
  return {
    accounts: accounts.map(({ id, name, counterparty, trackedFor, currency, createdAt, updatedAt }) => ({
      id, name, counterparty, trackedFor, currency, createdAt, updatedAt,
    })),
    entries: entries.map((entry): LedgerEntry => {
      const accountType = types.get(entry.accountId);
      if (!accountType) throw new LedgerError('The Ledger document contains an unknown account.');
      const isDebt = accountType === 'payable';
      if (entry.type === 'opening_balance') {
        return { ...entry, type: 'opening_balance', amountMinor: isDebt ? -entry.amountMinor : entry.amountMinor };
      }
      // Borrowing and recovering a loan both mean money received; repayment
      // of a debt and lending both mean money given.
      const isMoneyGiven = isDebt ? entry.type === 'settlement' : entry.type === 'increase';
      return { ...entry, type: isMoneyGiven ? 'money_given' : 'money_received' };
    }),
  };
};

export const migrateLedgerDocument = (value: unknown, ownerUserId: string): LedgerDocument => {
  if (!isLedgerRecord(value) || value.ownerUserId !== ownerUserId || !isNonemptyString(ownerUserId)) {
    throw new LedgerError('The Ledger document is invalid or belongs to a different account.');
  }
  const isLegacy = isLegacyLedgerDocument(value);
  if (!isLegacy && value.schemaVersion !== LEDGER_SCHEMA_VERSION) {
    throw new LedgerError('This Ledger document uses an unsupported schema version.');
  }
  const { updatedAt } = value;
  const { accounts, entries } = isLegacy ? migrateLegacyRows(value.accounts, value.entries) : value;
  if (!Array.isArray(accounts) || !accounts.every(isLedgerAccount) ||
      !Array.isArray(entries) || !entries.every(isLedgerEntry) || !isTimestamp(updatedAt)) {
    throw new LedgerError('The Ledger document is invalid.');
  }
  const accountIds = new Set(accounts.map(({ id }) => id));
  const entryIds = new Set(entries.map(({ id }) => id));
  if (accountIds.size !== accounts.length || entryIds.size !== entries.length ||
      entries.some(({ id, accountId }) => !accountIds.has(accountId) || accountIds.has(id))) {
    throw new LedgerError('The Ledger document contains duplicate IDs or an unknown account.');
  }

  const document: LedgerDocument = { schemaVersion: LEDGER_SCHEMA_VERSION, ownerUserId, updatedAt, accounts, entries };
  summarizeLedger(document);
  return document;
};

export const createEmptyLedger = (ownerUserId: string): LedgerDocument => ({
  schemaVersion: LEDGER_SCHEMA_VERSION,
  ownerUserId,
  updatedAt: new Date().toISOString(),
  accounts: [],
  entries: [],
});

export const DEFAULT_LEDGER_TRACKED_FOR = 'Me';

export const ledgerNameKey = (name: string): string => name.trim().toLowerCase();

export const getLedgerNames = (
  accounts: readonly LedgerAccount[],
  field: 'counterparty' | 'trackedFor',
): Map<string, string> => {
  const names = new Map<string, string>();
  if (field === 'trackedFor') names.set(ledgerNameKey(DEFAULT_LEDGER_TRACKED_FOR), DEFAULT_LEDGER_TRACKED_FOR);
  for (const account of accounts) {
    const name = account[field]?.trim();
    if (name && !names.has(ledgerNameKey(name))) names.set(ledgerNameKey(name), name);
  }
  return names;
};

export const ledgerRowsMatch = <T extends { id: string }>(a: T, b: T): boolean => {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return JSON.stringify(a, keys) === JSON.stringify(b, keys);
};

const normalizeAccountFields = (document: LedgerDocument, input: LedgerAccountFields) => {
  const name = input.name.trim();
  if (!name || !MINOR_UNITS_PER_CURRENCY.has(input.currency)) {
    throw new LedgerError('Enter an account name and supported currency.');
  }
  const counterparty = input.counterparty.trim();
  const trackedFor = input.trackedFor.trim() || DEFAULT_LEDGER_TRACKED_FOR;
  const counterparties = getLedgerNames(document.accounts, 'counterparty');
  const trackedNames = getLedgerNames(document.accounts, 'trackedFor');
  return {
    name,
    currency: input.currency,
    trackedFor: trackedNames.get(ledgerNameKey(trackedFor)) ?? trackedFor,
    counterparty: counterparties.get(ledgerNameKey(counterparty)) ?? (counterparty || undefined),
  };
};

export const updateLedgerAccount = (
  document: LedgerDocument, original: LedgerAccount, input: LedgerAccountFields,
): LedgerDocument => {
  const account = document.accounts.find(({ id }) => id === original.id);
  if (!account || !ledgerRowsMatch(account, original)) {
    throw new LedgerError('This account changed while you were editing. Reopen Ledger and try again.');
  }
  if (account.currency !== input.currency && document.entries.some(({ accountId }) => accountId === account.id)) {
    throw new LedgerError('Currency cannot change once the account has transactions.');
  }

  const updated = { ...account, ...normalizeAccountFields(document, input) };
  if (ledgerRowsMatch(updated, account)) return document;
  const now = new Date().toISOString();
  return {
    ...document,
    updatedAt: now,
    accounts: document.accounts.map((row) => row.id === account.id ? { ...updated, updatedAt: now } : row),
  };
};

export const addLedgerAccount = (document: LedgerDocument, input: LedgerAccountInput) => {
  const fields = normalizeAccountFields(document, input);
  const hasOpeningBalance = input.openingBalance.trim() !== '';
  const amountMinor = hasOpeningBalance ? parseLedgerAmount(input.openingBalance, fields.currency, { allowSigned: true }) : 0;
  if (amountMinor === null || (hasOpeningBalance && !isDate(input.openingDate))) {
    throw new LedgerError('Enter a valid opening balance and date.');
  }

  const now = new Date().toISOString();
  const account: LedgerAccount = {
    ...fields,
    id: generateUUID(),
    createdAt: now,
    updatedAt: now,
  };
  const openingEntry: LedgerEntry[] = amountMinor === 0 ? [] : [{
    id: generateUUID(),
    accountId: account.id,
    type: 'opening_balance',
    amountMinor,
    date: input.openingDate,
    createdAt: now,
  }];
  return {
    account,
    document: {
      ...document,
      updatedAt: now,
      accounts: [...document.accounts, account],
      entries: [...document.entries, ...openingEntry],
    },
  };
};

const normalizeEntryFields = (input: LedgerEntryFields, currency: string, isOpeningBalance: boolean) => {
  const amountMinor = parseLedgerAmount(input.amount, currency, { allowSigned: isOpeningBalance });
  const isValidType = isOpeningBalance ? input.type === 'opening_balance' : isNewLedgerEntryType(input.type);
  if (!amountMinor || !isDate(input.date) || !isValidType) {
    if (isOpeningBalance) throw new LedgerError('Enter a non-zero opening balance and a valid date, keeping the opening balance type.');
    throw new LedgerError('Enter a transaction type, a positive amount in the account currency, and a valid date.');
  }
  return { type: input.type, amountMinor, date: input.date, description: input.description.trim() || undefined };
};

export const updateLedgerEntry = (
  document: LedgerDocument, original: LedgerEntry, input: LedgerEntryFields,
): LedgerDocument => {
  const entry = document.entries.find(({ id }) => id === original.id);
  const account = document.accounts.find(({ id }) => id === original.accountId);
  if (!entry || !account || !ledgerRowsMatch(entry, original)) {
    throw new LedgerError('This transaction changed while you were editing. Reopen Ledger and try again.');
  }
  const updated = { ...entry, ...normalizeEntryFields(input, account.currency, entry.type === 'opening_balance') };
  if (ledgerRowsMatch(updated, entry)) return document;
  const entries = document.entries.map((row) => row.id === entry.id ? updated : row);
  calculateLedgerBalance(entries.filter(({ accountId }) => accountId === account.id));
  return { ...document, updatedAt: new Date().toISOString(), entries };
};

export const deleteLedgerItem = (document: LedgerDocument, deletion: LedgerDeletion): LedgerDocument => {
  const updatedAt = new Date().toISOString();
  if (deletion.kind === 'entry') {
    const original = deletion.entry;
    const entry = document.entries.find(({ id }) => id === original.id);
    if (!entry || !ledgerRowsMatch(entry, original)) {
      throw new LedgerError('This entry changed before it could be deleted. Reopen Ledger and try again.');
    }

    const entries = document.entries.filter(({ id }) => id !== original.id);
    calculateLedgerBalance(entries.filter(({ accountId }) => accountId === original.accountId));
    return { ...document, updatedAt, entries };
  }

  const accountId = deletion.account.id;
  const account = document.accounts.find(({ id }) => id === accountId);
  const entries = document.entries.filter((entry) => entry.accountId === accountId);
  const confirmedEntries = new Map(deletion.entries.map((entry) => [entry.id, entry]));
  const haveEntriesChanged = entries.length !== confirmedEntries.size || entries.some((entry) => {
    const confirmed = confirmedEntries.get(entry.id);
    return !confirmed || !ledgerRowsMatch(entry, confirmed);
  });
  if (!account || !ledgerRowsMatch(account, deletion.account) || haveEntriesChanged) {
    throw new LedgerError('This account or its entries changed before it could be deleted. Reopen Ledger and try again.');
  }

  return {
    ...document,
    updatedAt,
    accounts: document.accounts.filter(({ id }) => id !== accountId),
    entries: document.entries.filter((entry) => entry.accountId !== accountId),
  };
};

export const addLedgerEntry = (document: LedgerDocument, input: LedgerEntryInput): LedgerDocument => {
  const account = document.accounts.find(({ id }) => id === input.accountId);
  if (!account) throw new LedgerError('Select an existing Ledger account.');
  const fields = normalizeEntryFields(input, account.currency, false);

  const now = new Date().toISOString();
  const entry: LedgerEntry = {
    ...fields,
    id: generateUUID(),
    accountId: account.id,
    createdAt: now,
  };
  const entries = [...document.entries, entry];
  calculateLedgerBalance(entries.filter(({ accountId }) => accountId === account.id));
  return { ...document, updatedAt: now, entries };
};
