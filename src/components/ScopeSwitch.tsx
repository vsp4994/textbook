import { useI18n } from '../i18n';
import './ScopeSwitch.scss';

type AppScope = 'notes' | 'ledger';

interface ScopeSwitchProps {
  value: AppScope;
  onChange: (scope: AppScope) => void;
}

export const ScopeSwitch = ({ value, onChange }: ScopeSwitchProps) => {
  const { t } = useI18n();
  return (
    <div className="scope-switch" role="group" aria-label={t('app.scope')}>
      {(['notes', 'ledger'] as const).map((scope) => (
        <button key={scope} type="button" aria-pressed={value === scope}
          onClick={() => { if (scope !== value) onChange(scope); }}>
          {t(scope === 'notes' ? 'app.notes' : 'ledger.title')}
        </button>
      ))}
    </div>
  );
};
