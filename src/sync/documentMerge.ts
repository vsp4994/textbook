import type { AppDocument, Category, TodoItemType, TodoList } from '../types';

const deepEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

const parseTime = (value: string): number => {
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? 0 : timestamp;
};

const chooseValue = <T>(
  base: T | undefined,
  local: T,
  remote: T,
  hasBase: boolean,
  preferLocal: boolean
): T => {
  if (deepEqual(local, remote)) return local;
  if (hasBase && deepEqual(local, base)) return remote;
  if (hasBase && deepEqual(remote, base)) return local;
  return preferLocal ? local : remote;
};

interface Identifiable {
  id: string;
}

type MergeEntity<T extends Identifiable> = (
  base: T | undefined,
  local: T,
  remote: T,
  hasBase: boolean,
  preferLocal: boolean
) => T;

const mergeOptionalEntity = <T extends Identifiable>(
  base: T | undefined,
  local: T | undefined,
  remote: T | undefined,
  hasBase: boolean,
  preferLocal: boolean,
  mergeEntity: MergeEntity<T>
): T | undefined => {
  if (!local && !remote) return undefined;
  if (!local) {
    if (!hasBase || !base) return remote;
    if (remote && !deepEqual(remote, base)) return remote;
    return undefined;
  }
  if (!remote) {
    if (!hasBase || !base) return local;
    if (!deepEqual(local, base)) return local;
    return undefined;
  }

  if (hasBase && base) {
    if (deepEqual(local, base)) return remote;
    if (deepEqual(remote, base)) return local;
  }

  return mergeEntity(base, local, remote, hasBase, preferLocal);
};

const mergeById = <T extends Identifiable>(
  baseItems: T[] | undefined,
  localItems: T[],
  remoteItems: T[],
  hasBase: boolean,
  preferLocal: boolean,
  mergeEntity: MergeEntity<T>
): T[] => {
  const baseMap = new Map((baseItems ?? []).map((item) => [item.id, item]));
  const localMap = new Map(localItems.map((item) => [item.id, item]));
  const remoteMap = new Map(remoteItems.map((item) => [item.id, item]));

  const preferredOrder = preferLocal ? localItems : remoteItems;
  const secondaryOrder = preferLocal ? remoteItems : localItems;
  const orderedIds = [
    ...preferredOrder.map((item) => item.id),
    ...secondaryOrder.map((item) => item.id),
    ...(baseItems ?? []).map((item) => item.id),
  ].filter((id, index, ids) => ids.indexOf(id) === index);

  return orderedIds.flatMap((id) => {
    const merged = mergeOptionalEntity(
      baseMap.get(id),
      localMap.get(id),
      remoteMap.get(id),
      hasBase,
      preferLocal,
      mergeEntity
    );

    return merged ? [merged] : [];
  });
};

const mergeTodoItem: MergeEntity<TodoItemType> = (
  base,
  local,
  remote,
  hasBase,
  preferLocal
) => ({
  id: local.id,
  title: chooseValue(base?.title, local.title, remote.title, hasBase, preferLocal),
  description: chooseValue(
    base?.description,
    local.description,
    remote.description,
    hasBase,
    preferLocal
  ),
  completed: chooseValue(base?.completed, local.completed, remote.completed, hasBase, preferLocal),
  starred: chooseValue(base?.starred, local.starred, remote.starred, hasBase, preferLocal),
});

const mergeCategory: MergeEntity<Category> = (
  base,
  local,
  remote,
  hasBase,
  preferLocal
) => ({
  id: local.id,
  title: chooseValue(base?.title, local.title, remote.title, hasBase, preferLocal),
  collapsed: chooseValue(base?.collapsed, local.collapsed, remote.collapsed, hasBase, preferLocal),
  showCheckboxes: chooseValue(
    base?.showCheckboxes,
    local.showCheckboxes,
    remote.showCheckboxes,
    hasBase,
    preferLocal
  ),
  sortCheckedToBottom: chooseValue(
    base?.sortCheckedToBottom,
    local.sortCheckedToBottom,
    remote.sortCheckedToBottom,
    hasBase,
    preferLocal
  ),
  depth: chooseValue(base?.depth, local.depth, remote.depth, hasBase, preferLocal),
  items: mergeById(base?.items, local.items, remote.items, hasBase, preferLocal, mergeTodoItem),
  subcategories: mergeById(
    base?.subcategories,
    local.subcategories,
    remote.subcategories,
    hasBase,
    preferLocal,
    mergeCategory
  ),
});

const mergeTodoList: MergeEntity<TodoList> = (
  base,
  local,
  remote,
  hasBase,
  preferLocal
) => ({
  id: local.id,
  title: chooseValue(base?.title, local.title, remote.title, hasBase, preferLocal),
  color: chooseValue(base?.color, local.color, remote.color, hasBase, preferLocal),
  categories: mergeById(
    base?.categories,
    local.categories,
    remote.categories,
    hasBase,
    preferLocal,
    mergeCategory
  ),
});

export const mergeDocuments = (
  base: AppDocument | null,
  local: AppDocument,
  remote: AppDocument,
  { preferLocalOnConflict = false } = {}
): AppDocument => {
  const hasBase = base !== null;
  let preferLocal = preferLocalOnConflict || parseTime(local.updatedAt) >= parseTime(remote.updatedAt);
  if (base) {
    const localChanged = !documentsHaveSameContent(local, base);
    const remoteChanged = !documentsHaveSameContent(remote, base);
    // When just one side changed, its ordering should win even with clock skew.
    if (localChanged !== remoteChanged) preferLocal = localChanged;
  }
  const lists = mergeById(base?.lists, local.lists, remote.lists, hasBase, preferLocal, mergeTodoList);

  return {
    version: Math.max(local.version, remote.version, base?.version ?? 1),
    // Once a remote document exists, keep its identity while merging local content into it.
    documentId: remote.documentId || local.documentId,
    updatedAt: new Date().toISOString(),
    lists,
    syncMetadata: {
      lastSyncedAt: local.syncMetadata.lastSyncedAt ?? remote.syncMetadata.lastSyncedAt,
      remoteRevision: local.syncMetadata.remoteRevision ?? remote.syncMetadata.remoteRevision,
      isDirty: true,
      documentVersion:
        Math.max(
          local.syncMetadata.documentVersion,
          remote.syncMetadata.documentVersion,
          base?.syncMetadata.documentVersion ?? 1
        ) + 1,
    },
  };
};

export const documentsHaveSameContent = (left: AppDocument, right: AppDocument): boolean => {
  const serializeContent = ({ version, documentId, lists }: AppDocument) =>
    JSON.stringify({ version, documentId, lists }, (_key, value: unknown) => {
      // Merge can rebuild a category with its keys in a different order.
      // Only array order (lists, categories, tasks) is part of the content.
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
      const entries = Object.entries(value);
      entries.sort(([leftKey], [rightKey]) => {
        if (leftKey === rightKey) return 0;
        return leftKey < rightKey ? -1 : 1;
      });
      return Object.fromEntries(entries);
    });

  return serializeContent(left) === serializeContent(right);
};
