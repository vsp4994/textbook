import { Icon } from '../components/Icon';
import { SearchInput } from './SearchInput';
import { useI18n } from '../i18n';

export interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  onClose: () => void;
}

export const SearchBar = ({ value, onChange, onClose }: SearchBarProps) => {
  const { t } = useI18n();
  return (
    <div className="search-bar">
      <SearchInput value={value} onChange={onChange} />
      <button
        type="button"
        className="btn btn-outline search-bar__close"
        onClick={onClose}
        title={t('search.close')}
        aria-label={t('search.close')}
      >
        <Icon name="ri-close-line" />
      </button>
    </div>
  );
};
