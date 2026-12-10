import type { ReactNode } from 'react';
import { Icon } from './Icon';
import { EmptyState } from './EmptyState';
import { useI18n } from '../i18n';
import type { StarredItemEntry } from '../utils/categoryUtils';

export interface StarredListProps {
  entries: StarredItemEntry[];
  onOpenList: (listId: string) => void;
  renderTodoItem: (
    item: StarredItemEntry['item'],
    showCheckboxes: boolean,
    categoryId?: string,
    sortCheckedToBottom?: boolean
  ) => ReactNode;
}

interface StarredContextBox {
  key: string;
  path: string[];
  items: StarredItemEntry[];
}

interface StarredGroup {
  listId: string;
  listTitle: string;
  boxes: StarredContextBox[];
}

export const StarredList = ({ entries, onOpenList, renderTodoItem }: StarredListProps) => {
  const { t } = useI18n();
  const groups: StarredGroup[] = [];
  const groupIndex = new Map<string, number>();
  for (const entry of entries) {
    let group = groups[groupIndex.get(entry.listId) ?? -1];
    if (!group) {
      group = { listId: entry.listId, listTitle: entry.listTitle, boxes: [] };
      groupIndex.set(entry.listId, groups.length);
      groups.push(group);
    }

    const contextKey = entry.categoryPath.join(' / ');
    let box = group.boxes.find((b) => b.key === contextKey);
    if (!box) {
      box = { key: contextKey, path: entry.categoryPath, items: [] };
      group.boxes.push(box);
    }
    box.items.push(entry);
  }

  return (
    <div className="starred-list">
      {groups.length === 0 ? (
        <EmptyState
          icon="ri-star-line"
          title={t('app.starredEmpty.title')}
          subtitle={t('app.starredEmpty.subtitle')}
        />
      ) : (
        <div className="starred-groups">
          {groups.map((group) => (
            <section key={group.listId} className="starred-group">
              <button
                className="starred-group-header"
                onClick={() => onOpenList(group.listId)}
                type="button"
                title={t('app.openList', { title: group.listTitle })}
              >
                <Icon name="ri-arrow-right-up-line" className="starred-group-icon" />
                <span className="starred-group-title">{group.listTitle}</span>
                <span className="starred-group-count">
                  {group.boxes.reduce((n, box) => n + box.items.length, 0)}
                </span>
              </button>

              <div className="starred-group-boxes">
                {group.boxes.map((box) => (
                  <div key={box.key} className="starred-context-box">
                    <div className="starred-item-context" title={box.key}>
                      <Icon name="ri-folder-line" />
                      {box.key}
                    </div>
                    <div className="starred-context-items">
                      {box.items.map((entry) => (
                        <div key={entry.item.id} className="starred-item">
                          {renderTodoItem(entry.item, entry.showCheckboxes, entry.categoryId, false)}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};

