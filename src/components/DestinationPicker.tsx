import React, { useState } from 'react';
import { Icon } from './Icon';
import { localizeErrorMessage, useI18n, type TFunction } from '../i18n';

export interface DestinationPickerNode<T> {
  target: T;
  id: string;
  title: string;
  depth: number;
  disabled: boolean;
  disabledReason?: string;
  isCurrent?: boolean;
  isSelected?: boolean;
  isRoot?: boolean;
}

export interface DestinationPickerSection<T> {
  listId: string;
  listTitle: string;
  isCurrentList?: boolean;
  rootTarget?: DestinationPickerNode<T> | null;
  nodes: DestinationPickerNode<T>[];
}

interface DestinationPickerProps<T> {
  sections: DestinationPickerSection<T>[];
  emptyMessage: string;
  onSelect: (target: T) => void;
  localizeTitle?: (t: TFunction, title: string) => string;
  showEmptySections?: boolean;
}

export const DestinationPicker = <T,>({
  sections,
  emptyMessage,
  onSelect,
  localizeTitle = (_t, title) => title,
  showEmptySections = true,
}: DestinationPickerProps<T>): React.ReactElement => {
  const { t } = useI18n();
  const [collapsedListIds, setCollapsedListIds] = useState<Set<string>>(
    () => new Set(sections.map((section) => section.listId))
  );
  const hasDestinations = sections.some(
    (section) => section.rootTarget !== null && section.rootTarget !== undefined || section.nodes.length > 0
  );

  const toggleList = (listId: string): void => {
    setCollapsedListIds((previous) => {
      const next = new Set(previous);
      if (next.has(listId)) {
        next.delete(listId);
      } else {
        next.add(listId);
      }
      return next;
    });
  };

  const renderNode = (node: DestinationPickerNode<T>): React.ReactElement => (
    <button
      key={node.id}
      type="button"
      className={`move-destination${node.disabled ? ' is-disabled' : ''}${node.isSelected ? ' is-selected' : ''}${node.isRoot ? ' move-destination--root' : ''}`}
      style={{ paddingLeft: `${12 + (node.depth - 1) * 18}px` }}
      disabled={node.disabled}
      title={
        node.disabledReason
          ? localizeErrorMessage(t, node.disabledReason)
          : undefined
      }
      onClick={() => onSelect(node.target)}
    >
      <Icon name={node.isRoot ? 'ri-add-box-line' : node.disabled ? 'ri-lock-line' : 'ri-corner-down-right-line'} size={16} />
      <span>{localizeTitle(t, node.title)}</span>
      {node.isCurrent && (
        <span className="move-destination-current">{t('move.current')}</span>
      )}
      {node.isSelected && (
        <Icon name="ri-check-line" size={16} className="move-destination-selected" />
      )}
    </button>
  );

  return (
    <div className="move-destination-list" onClick={(event) => event.stopPropagation()}>
      {!hasDestinations && <p className="move-empty-note">{emptyMessage}</p>}
      {sections.map((section) => {
        if (!section.rootTarget && section.nodes.length === 0) {
          if (!showEmptySections) return null;
          return (
            <div key={section.listId} className="move-section">
              <span className="move-section-header move-section-header--empty">
                <span className="move-section-title">{section.listTitle}</span>
              </span>
            </div>
          );
        }

        const isCollapsed = collapsedListIds.has(section.listId);
        const destinationCount = (section.rootTarget ? 1 : 0) + section.nodes.length;
        return (
          <div key={section.listId} className="move-section">
            <button
              type="button"
              className="move-section-header"
              aria-expanded={!isCollapsed}
              aria-controls={`destination-section-${section.listId}`}
              onClick={() => toggleList(section.listId)}
            >
              <Icon name={isCollapsed ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'} size={18} />
              <span className="move-section-title">{section.listTitle}</span>
              {section.isCurrentList && (
                <span className="move-section-current">{t('move.current')}</span>
              )}
              <span className="move-section-count">{destinationCount}</span>
            </button>
            {!isCollapsed && (
              <div id={`destination-section-${section.listId}`} className="move-section-body">
                {section.rootTarget && renderNode(section.rootTarget)}
                {section.nodes.map(renderNode)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
