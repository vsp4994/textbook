import {
  DEFAULT_LIST_COLOR,
  type AppDocument,
  type Category,
  type ListColor,
  type SyncMetadata,
  type TodoItemType,
  type TodoList,
} from '../types';
import { migrateCategories } from './categoryUtils';
import { generateUUID } from './uuid';

const DEFAULT_SYNC_METADATA: SyncMetadata = {
  lastSyncedAt: null,
  remoteRevision: null,
  isDirty: false,
  documentVersion: 1,
};

export const createEmptyDocument = (): AppDocument => ({
  version: 1,
  documentId: generateUUID(),
  updatedAt: new Date().toISOString(),
  lists: [],
  syncMetadata: { ...DEFAULT_SYNC_METADATA },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isTodoItem = (value: unknown): value is TodoItemType => {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || typeof value.title !== 'string') return false;
  if (typeof value.completed !== 'boolean') return false;
  return (
    (value.description == null || typeof value.description === 'string') &&
    (value.starred == null || typeof value.starred === 'boolean')
  );
};

const isCategory = (value: unknown): value is Category => {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || typeof value.title !== 'string') return false;
  if (!Array.isArray(value.items) || !value.items.every(isTodoItem)) return false;
  if (!Array.isArray(value.subcategories) || !value.subcategories.every(isCategory)) return false;
  return (
    (value.collapsed === undefined || typeof value.collapsed === 'boolean') &&
    (value.showCheckboxes === undefined || typeof value.showCheckboxes === 'boolean') &&
    (value.sortCheckedToBottom == null || typeof value.sortCheckedToBottom === 'boolean') &&
    (value.depth === undefined || (typeof value.depth === 'number' && Number.isInteger(value.depth)))
  );
};

const isTodoList = (value: unknown): value is TodoList => {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || typeof value.title !== 'string') return false;
  return Array.isArray(value.categories) && value.categories.every(isCategory);
};

const isListColor = (value: unknown): value is ListColor =>
  value === 'red' ||
  value === 'green' ||
  value === 'blue' ||
  value === 'yellow' ||
  value === 'orange' ||
  value === 'violet' ||
  value === 'gray';

export const isAppDocument = (value: unknown): value is AppDocument => {
  if (!isRecord(value)) return false;
  if (typeof value.documentId !== 'string' || typeof value.updatedAt !== 'string') return false;
  if (!Array.isArray(value.lists) || !value.lists.every(isTodoList)) return false;
  if (!isRecord(value.syncMetadata)) return false;
  const { documentVersion } = value.syncMetadata;
  return (
    (value.version == null || (typeof value.version === 'number' && Number.isInteger(value.version))) &&
    (documentVersion == null || (typeof documentVersion === 'number' && Number.isInteger(documentVersion)))
  );
};

const withoutLegacyNavigation = (document: AppDocument & { activeListId?: unknown }): AppDocument => {
  const content = { ...document };
  delete content.activeListId;
  return content;
};

export const migrateDocument = (document: AppDocument): AppDocument => ({
  ...withoutLegacyNavigation(document),
  version: document.version ?? 1,
  lists: document.lists.map((list) => ({
    ...list,
    color: isListColor(list.color) ? list.color : DEFAULT_LIST_COLOR,
    categories: migrateCategories(list.categories),
  })),
  syncMetadata: {
    ...DEFAULT_SYNC_METADATA,
    ...document.syncMetadata,
    documentVersion: document.syncMetadata?.documentVersion ?? 1,
  },
});

export const markDocumentSynced = (
  document: AppDocument,
  remoteRevision: string,
  syncedAt = new Date().toISOString()
): AppDocument => ({
  ...withoutLegacyNavigation(document),
  syncMetadata: {
    documentVersion: document.syncMetadata.documentVersion,
    isDirty: false,
    lastSyncedAt: syncedAt,
    remoteRevision,
  },
});
