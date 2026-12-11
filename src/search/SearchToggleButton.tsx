import { Icon } from '../components/Icon';
import { useI18n } from '../i18n';

export interface SearchToggleButtonProps {
  isOpen: boolean;
  onToggle: () => void;
  className?: string;
}

export const SearchToggleButton = ({ isOpen, onToggle, className = '' }: SearchToggleButtonProps) => {
  const { t } = useI18n();
  const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  const shortcutLabel = isMac ? '⌘O' : 'Ctrl+O';
  return (
    <button
      className={`btn btn-outline ${className}`}
      onClick={onToggle}
      type="button"
      title={isOpen ? t('search.close') : `${t('search.search')} (${shortcutLabel})`}
      aria-keyshortcuts={isMac ? 'Meta+O' : 'Control+O'}
      aria-label={isOpen ? t('search.close') : t('search.search')}
    >
      <Icon name={isOpen ? 'ri-close-line' : 'ri-search-line'} />
      <span className="search-toggle-label">
        {isOpen ? t('search.close') : t('search.search')}
      </span>
    </button>
  );
};
