import React from 'react';
import { Modal } from './Modal';
import { DestinationPicker } from './DestinationPicker';
import { useI18n, type TFunction } from '../i18n';
import type { MoveSection, MoveTarget } from '../utils/moveUtils';

export interface MoveModalProps {
  title: string;
  sections: MoveSection[];
  onClose: () => void;
  onMove: (target: MoveTarget) => void;
}

const localizeRootTitle = (t: TFunction, title: string): string => {
  if (title === 'Make it a top-level (Main) Category') {
    return t('move.makeMainCategory');
  }
  const match = /^As a Main Category in \u201C(.+)\u201D$/.exec(title);
  if (match) return t('move.asMainCategory', { list: match[1] });
  return title;
};

export const MoveModal: React.FC<MoveModalProps> = ({ title, sections, onClose, onMove }) => {
  const { t } = useI18n();
  const pickerSections = sections.map((section) => ({
    ...section,
    rootTarget: section.rootTarget
      ? { ...section.rootTarget, isRoot: true }
      : null,
  }));

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={title}
      message=""
      type="info"
      onConfirm={() => undefined}
      confirmLabel=""
      cancelLabel=""
      actions={<></>}
    >
      <DestinationPicker
        sections={pickerSections}
        emptyMessage={t('move.noDestinations')}
        onSelect={onMove}
        localizeTitle={localizeRootTitle}
        showEmptySections={false}
      />
      <button type="button" className="move-modal-close" onClick={onClose}>
        {t('common.close')}
      </button>
    </Modal>
  );
};
