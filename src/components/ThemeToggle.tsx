import { useI18n } from '../i18n';
import { useTheme } from '../theme/ThemeContext';

interface ThemeToggleProps {
  className?: string;
  showLabel?: boolean;
  onSelect?: () => void;
}

export const ThemeToggle = ({ className = '', showLabel = false, onSelect }: ThemeToggleProps) => {
  const { theme, toggleTheme } = useTheme();
  const { t } = useI18n();
  const label = t(theme === 'dark' ? 'theme.switchToLight' : 'theme.switchToDark');

  return (
    <button
      type="button"
      className={`btn btn-outline theme-toggle ${className}`}
      title={label}
      aria-label={label}
      onClick={() => {
        toggleTheme();
        onSelect?.();
      }}
    >
      <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
      {showLabel && <span>{label}</span>}
    </button>
  );
};
