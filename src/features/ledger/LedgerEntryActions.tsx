import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n';

interface LedgerEntryActionsProps {
  onEdit?: () => void;
  onDelete: () => void;
  isDisabled?: boolean;
}

export const LedgerEntryActions = ({ onEdit, onDelete, isDisabled = false }: LedgerEntryActionsProps) => {
  const { t } = useI18n();
  return (
    <div className="ledger-entry-actions">
      {onEdit && <button type="button" className="btn btn-outline" disabled={isDisabled}
        aria-label={t('ledger.editEntry')} title={t('ledger.editEntry')} onClick={onEdit}>
        <Icon name="ri-pencil-line" />
      </button>}
      <button type="button" className="btn btn-outline ledger-delete-action" disabled={isDisabled}
        aria-label={t('ledger.deleteEntry')} title={t('ledger.deleteEntry')} onClick={onDelete}>
        <Icon name="ri-delete-bin-line" />
      </button>
    </div>
  );
};
