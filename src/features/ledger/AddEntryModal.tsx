import { useI18n } from '../../i18n';
import { EntryModal, type EntryModalControls } from './EntryModal';
import type { AddEntryFormInput } from './LedgerForms';

type AddEntryModalProps = AddEntryFormInput & EntryModalControls;

export const AddEntryModal = ({ onClose, fallbackFocusRef, ...formProps }: AddEntryModalProps) => {
  const { t } = useI18n();
  return (
    <EntryModal title={t('ledger.addEntry')} formProps={formProps}
      onClose={onClose} fallbackFocusRef={fallbackFocusRef} />
  );
};
