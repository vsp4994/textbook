export interface TodoItemType {
  id: string;
  title: string;
  description: string;
  completed: boolean;
  starred: boolean;
}

export interface Category {
  id: string;
  title: string;
  collapsed: boolean;
  showCheckboxes: boolean;
  sortCheckedToBottom: boolean;
  items: TodoItemType[];
  subcategories: Category[];
  depth: number;
}

export interface TodoList {
  id: string;
  title: string;
  color: ListColor;
  categories: Category[];
}

export type ListColor = 'red' | 'green' | 'blue' | 'yellow' | 'orange' | 'violet' | 'gray';

export const DEFAULT_LIST_COLOR: ListColor = 'gray';

export interface SyncMetadata {
  lastSyncedAt: string | null;
  remoteRevision: string | null;
  // Populated only on the confirmed IndexedDB sync base.
  remoteFileId?: string;
  isDirty: boolean;
  documentVersion: number;
}

export interface AppDocument {
  version: number;
  documentId: string;
  updatedAt: string;
  lists: TodoList[];
  activeListId: string;
  syncMetadata: SyncMetadata;
}

// Synthetic list id used by the always-visible "Starred" view in the left nav.
// No real TodoList row owns this id, so it is never persisted as a list or as
// the document's activeListId — navigating to it is purely in-memory.
export const STARRED_LIST_ID = '__starred__';

export interface DriveUser {
  id: string;
  displayName: string;
  emailAddress: string;
}

export interface DriveFileMetadata {
  id: string;
  version: string;
  modifiedTime: string;
}

export type SyncStatus =
  | 'local-only'
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'reauth-required'
  | 'error';

export const MAX_DEPTH = 3;

export const DB_NAME = 'TodoAppDatabase';
export const DB_VERSION = 1;
export const STORE_NAME = 'documents';

// Kept only so existing installations can be migrated without losing data.
export const LEGACY_DOC_ID_KEY = 'current_document';
export const GUEST_DOC_ID_KEY = 'document:guest';
export const USER_DOC_ID_PREFIX = 'document:user:';
export const SYNC_BASE_ID_PREFIX = 'sync-base:user:';
export const ACTIVE_USER_STORAGE_KEY = 'textbook_active_user_id';
