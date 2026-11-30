import type { AppDocument } from '../src/types';

export const makeDocument = (): AppDocument => ({
  version: 1, documentId: 'notebook', updatedAt: '2026-11-29T08:00:00Z', activeListId: 'list',
  syncMetadata: { isDirty: false, documentVersion: 1, lastSyncedAt: null, remoteRevision: null },
  lists: [{ id: 'list', title: 'Home', categories: [{
    id: 'category', title: 'Today', collapsed: true, showCheckboxes: true,
    sortCheckedToBottom: false, depth: 1, subcategories: [],
    items: [{ id: 'task', title: 'Learn', description: 'Original note', completed: false, starred: true }],
  }] }],
});
export const revision = 'a'.repeat(64);
export const nextRevision = 'b'.repeat(64);
export const user = { id: 'drive-user', displayName: 'Learner', emailAddress: 'learner@example.com' };
