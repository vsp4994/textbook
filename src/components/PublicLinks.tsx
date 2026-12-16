import { useI18n } from '../i18n';
import { Icon } from './Icon';
import type { PublicPage } from './PublicInformationModal';

interface PublicLinksProps {
  variant: 'header' | 'menu';
  onSelect: (page: PublicPage) => void;
}

export const PublicLinks = ({ variant, onSelect }: PublicLinksProps) => {
  const { t } = useI18n();

  return (
    <div className={`public-links public-links--${variant}`} role="group" aria-label={t('legal.navigation')}>
      {(['about', 'privacy', 'terms'] as const).map((page) => (
        <button
          key={page}
          type="button"
          className={variant === 'menu' ? 'icon-btn' : 'btn btn-outline'}
          title={t(`legal.${page}`)}
          aria-label={t(`legal.${page}`)}
          aria-haspopup="dialog"
          onClick={() => onSelect(page)}
        >
          {variant === 'menu'
            ? <Icon name={{ about: 'ri-information-line', privacy: 'ri-shield-line', terms: 'ri-file-text-line' }[page]} />
            : t(`legal.${page}`)}
        </button>
      ))}
    </div>
  );
};
