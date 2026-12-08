import React, { useMemo, useState } from 'react';
import { DestinationPicker, type DestinationPickerSection } from './DestinationPicker';
import { Modal } from './Modal';
import { useI18n } from '../i18n';
import type { LinkDestinationNode, LinkDestinationSection } from '../utils/linkDestinations';

export interface SaveLinkModalProps {
  url: string;
  initialTitle: string;
  sections: LinkDestinationSection[];
  isSaving: boolean;
  onClose: () => void;
  onSave: (title: string, destination: LinkDestinationNode) => void;
}

export const SaveLinkModal: React.FC<SaveLinkModalProps> = ({
  url,
  initialTitle,
  sections,
  isSaving,
  onClose,
  onSave,
}) => {
  const { t } = useI18n();
  const [title, setTitle] = useState(initialTitle);
  const [selectedDestinationId, setSelectedDestinationId] = useState<string | null>(null);
  const destinationSections = useMemo<DestinationPickerSection<LinkDestinationNode>[]>(
    () =>
      sections.map((section) => ({
        listId: section.listId,
        listTitle: section.listTitle,
        nodes: section.nodes.map((node) => ({
          target: node,
          id: node.id,
          title: node.title,
          depth: node.depth,
          disabled: false,
          isSelected: node.categoryId === selectedDestinationId,
        })),
      })),
    [sections, selectedDestinationId]
  );
  const selectedDestination = sections
    .flatMap((section) => section.nodes)
    .find((node) => node.categoryId === selectedDestinationId);
  const hasValidForm = Boolean(title.trim()) && selectedDestination !== undefined && !isSaving;

  const handleSave = (): void => {
    if (!hasValidForm || !selectedDestination) return;
    onSave(title.trim(), selectedDestination);
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('link.saveTitle')}
      message=""
      type="info"
      onConfirm={handleSave}
      actions={
        <div className="modal-actions save-link-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSaving}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn btn-primary" onClick={handleSave} disabled={!hasValidForm}>
            {t('common.save')}
          </button>
        </div>
      }
    >
      <div className="save-link-modal-content">
        <label className="save-link-field">
          <span>{t('link.urlLabel')}</span>
          <span className="save-link-url" role="textbox" aria-readonly="true">
            {url}
          </span>
        </label>

        <label className="save-link-field" htmlFor="save-link-title">
          <span>{t('link.titleLabel')}</span>
          <input
            id="save-link-title"
            type="text"
            value={title}
            placeholder={t('link.titlePlaceholder')}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        <div className="save-link-destination">
          <span className="save-link-field-label">{t('link.destinationLabel')}</span>
          <DestinationPicker
            sections={destinationSections}
            emptyMessage={t('link.noDestinations')}
            onSelect={(destination) => setSelectedDestinationId(destination.categoryId)}
          />
          {selectedDestination && (
            <p className="save-link-selected-destination">
              {t('link.selectedDestination', {
                path: selectedDestination.breadcrumb.join(' / '),
                list: sections.find((section) => section.listId === selectedDestination.listId)?.listTitle ?? '',
              })}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
};
