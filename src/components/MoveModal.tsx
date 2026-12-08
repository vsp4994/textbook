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

/**
 * Destination-picker modal for the "Move to ..." feature.
 *
 * The modal is intentionally full of destination buttons: clicking one performs
 * the move immediately, so there are no separate action (confirm/cancel)
 * buttons — only a subtle close affordance. Each list is rendered as a
 * fold/unfold accordion: the list title is a header that opens/closes that
 * list's destinations, so a document with many categories stays scannable (you
 * just see the list of list titles, then open the one you want). Categories are
 * laid out in their tree order (Main → sub → sub-sub) under their list header;
 * the current list is marked, and invalid destinations (would exceed the
 * 3-level depth cap) are disabled with an explanatory tooltip.
 *
 * The section titles come from moveUtils (stable English contract). The two
 * generated titles ("Make it a top-level (Main) Category" and "As a Main
 * Category in "…") are translated here at the UI boundary; category titles are
 * user data and pass through unchanged.
 */

/** Translates the moveUtils root-destination title at the UI boundary. */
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
