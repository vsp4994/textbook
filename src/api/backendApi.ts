import type { AppDocument, Category, DriveUser, TodoItemType } from '../types';
import { isAppDocument } from '../utils/documentUtils';

const REQUEST_TIMEOUT_MS = 30_000;

// Error codes belong to the transport. The UI translates them into useful messages.
export class BackendApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = 'BackendApiError';
    this.status = status;
    this.code = code;
  }
}

export interface BackendSession {
  user: DriveUser;
  googleReauthRequired: boolean;
}

export interface DriveSnapshot {
  revision: string;
  documents: { fileId: string; document: AppDocument }[];
  needsWrite: boolean;
}

export interface SnapshotResult {
  revision: string;
  document: AppDocument;
}

export interface ReminderSettings {
  timezone: string;
  hour: number;
  minute: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isRevision = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// The existing importer accepts older documents. API responses must have the
// complete current shape supplied by the corrected backend, including notes.
const isCurrentDocument = (value: unknown): value is AppDocument => {
  if (!isAppDocument(value) || value.version !== 1) return false;
  const validTask = (task: TodoItemType): boolean =>
    typeof task.description === 'string' && typeof task.starred === 'boolean';
  const validCategory = (category: Category): boolean =>
    typeof category.collapsed === 'boolean' &&
    typeof category.showCheckboxes === 'boolean' &&
    typeof category.sortCheckedToBottom === 'boolean' &&
    Number.isInteger(category.depth) &&
    category.items.every(validTask) && category.subcategories.every(validCategory);
  const metadata = value.syncMetadata;
  return typeof value.activeListId === 'string' &&
    (value.activeListId === '' || value.lists.some((list) => list.id === value.activeListId)) &&
    Number.isFinite(Date.parse(value.updatedAt)) &&
    typeof metadata.isDirty === 'boolean' && Number.isInteger(metadata.documentVersion) &&
    (metadata.lastSyncedAt === null || typeof metadata.lastSyncedAt === 'string') &&
    (metadata.remoteRevision === null || typeof metadata.remoteRevision === 'string') &&
    value.lists.every((list) => list.categories.every(validCategory));
};

const isSession = (value: unknown): value is BackendSession =>
  isRecord(value) && isRecord(value.user) &&
  typeof value.user.id === 'string' && value.user.id.length > 0 &&
  typeof value.user.displayName === 'string' && typeof value.user.emailAddress === 'string' &&
  typeof value.googleReauthRequired === 'boolean';

const isSnapshot = (value: unknown): value is DriveSnapshot =>
  isRecord(value) && isRevision(value.revision) && typeof value.needsWrite === 'boolean' &&
  Array.isArray(value.documents) && value.documents.every((entry: unknown) =>
    isRecord(entry) && typeof entry.fileId === 'string' && isCurrentDocument(entry.document));

const isSnapshotResult = (value: unknown): value is SnapshotResult =>
  isRecord(value) && isRevision(value.revision) && isCurrentDocument(value.document);

export const getApiBaseUrl = (): string => {
  const configured: unknown = import.meta.env.VITE_API_BASE_URL;
  if (typeof configured !== 'string' || configured.trim() === '') {
    throw new BackendApiError(0, 'api_configuration');
  }
  try {
    const url = new URL(configured);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || url.pathname.replace(/\/$/, '') !== '/api/v1') {
      throw new Error('Invalid API URL');
    }
    return url.href.replace(/\/$/, '');
  } catch {
    throw new BackendApiError(0, 'api_configuration');
  }
};

const request = async (path: string, init: RequestInit = {}): Promise<unknown> => {
  const url = `${getApiBaseUrl()}${path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const headers = new Headers(init.headers);
  headers.set('X-Textbook-Request', '1');
  if (init.body) headers.set('Content-Type', 'application/json');
  try {
    // The browser attaches the HttpOnly cookie. No Google token is readable by JS.
    const response = await fetch(url, {
      ...init, headers, signal: controller.signal, credentials: 'include',
      cache: 'no-store', redirect: 'error',
    });
    if (response.status === 204) return null;
    const value: unknown = await response.json().catch(() => {
      if (controller.signal.aborted) throw new BackendApiError(0, 'network_unavailable');
      return null;
    });
    if (!response.ok) {
      const code = isRecord(value) && typeof value.code === 'string' ? value.code : 'api_error';
      throw new BackendApiError(response.status, code);
    }
    return value;
  } catch (error: unknown) {
    if (error instanceof BackendApiError) throw error;
    throw new BackendApiError(0, 'network_unavailable');
  } finally {
    clearTimeout(timeout);
  }
};

const requestJson = async <T>(
  path: string, validate: (value: unknown) => value is T, init?: RequestInit,
): Promise<T> => {
  const value = await request(path, init);
  if (!validate(value)) throw new BackendApiError(502, 'invalid_response');
  return value;
};

export const getBackendSession = (): Promise<BackendSession> => requestJson('/auth/me', isSession);
export const logoutBackendSession = async (): Promise<void> => { await request('/auth/logout', { method: 'POST' }); };

export const readDriveSnapshot = (userId: string): Promise<DriveSnapshot> =>
  requestJson('/drive/snapshot', isSnapshot, { headers: { 'X-Textbook-User': userId } });

export const writeDriveSnapshot = (
  userId: string, expectedRevision: string, document: AppDocument,
): Promise<SnapshotResult> => requestJson('/drive/snapshot', isSnapshotResult, {
  method: 'PUT', headers: { 'X-Textbook-User': userId },
  body: JSON.stringify({ expectedRevision, document }),
});

export const getPushPublicKey = async (): Promise<string> => {
  const value = await request('/notifications/public-key');
  if (!isRecord(value) || typeof value.publicKey !== 'string' || value.publicKey === '') {
    throw new BackendApiError(502, 'invalid_response');
  }
  return value.publicKey;
};

export const savePushSubscription = async (
  subscription: PushSubscriptionJSON, settings: ReminderSettings,
): Promise<string> => {
  const value = await request('/notifications/subscription', {
    method: 'PUT', body: JSON.stringify({ subscription, timezone: settings.timezone, hour: settings.hour, minute: settings.minute }),
  });
  if (!isRecord(value) || typeof value.id !== 'string') throw new BackendApiError(502, 'invalid_response');
  return value.id;
};

export const removePushSubscription = async (id: string): Promise<void> => {
  await request(`/notifications/subscription/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

export const isRetryableError = (error: unknown): boolean => error instanceof BackendApiError && (
  error.code === 'network_unavailable' || error.status === 429 ||
  (error.status >= 500 && error.code !== 'invalid_response') ||
  error.code === 'revision_conflict' || error.code === 'concurrent_update'
);
