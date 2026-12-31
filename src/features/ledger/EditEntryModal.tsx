import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { EntryModal, type EntryModalControls } from './EntryModal';
import type { EditEntryFormInput } from './LedgerForms';

type EditEntryModalProps = EditEntryFormInput & EntryModalControls & {
  onDelete: () => void;
  confirmation: ReactNode;
};

export const EditEntryModal = ({ onClose, fallbackFocusRef, onDelete, confirmation, ...formProps }: EditEntryModalProps) => {
  const { t } = useI18n();
  const account = formProps.accounts.find(({ id }) => id === formProps.entry.accountId);
  return (
    <EntryModal title={<>{t('ledger.editEntry')}{account && <> • <small>{account.name}</small></>}</>}
      formProps={formProps} onClose={onClose} fallbackFocusRef={fallbackFocusRef}
      onDelete={onDelete} confirmation={confirmation} />
  );
};
