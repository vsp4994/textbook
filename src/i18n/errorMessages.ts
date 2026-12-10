import { en, type TranslationKey, type TFunction } from './translations';

const EN_TO_KEY = new Map<string, TranslationKey>();
for (const [key, value] of Object.entries(en) as [TranslationKey, string][]) {
  if (!EN_TO_KEY.has(value)) EN_TO_KEY.set(value, key);
}

interface InterpolationRule {
  pattern: RegExp;
  render: (t: TFunction, match: RegExpExecArray) => string;
}

const INTERPOLATION_RULES: InterpolationRule[] = [
  {
    pattern: /^Invalid task URL: (.+)$/,
    render: (t, match) => t('import.error.invalidUrl', { url: match[1] }),
  },
  {
    pattern: /^Category nesting cannot exceed (\d+) levels\.$/,
    render: (t, match) => t('import.error.nestingTooDeep', { level: match[1] }),
  },
  {
    pattern: /^Invalid items or subcategories in "(.+)"\.$/,
    render: (t, match) => t('import.error.invalidItemsIn', { title: match[1] }),
  },
  {
    pattern: /^Invalid task title in "(.+)"\.$/,
    render: (t, match) => t('import.error.invalidTaskIn', { title: match[1] }),
  },
];

export const localizeErrorMessage = (t: TFunction, message: string): string => {
  const exactKey = EN_TO_KEY.get(message);
  if (exactKey) return t(exactKey);

  for (const rule of INTERPOLATION_RULES) {
    const match = rule.pattern.exec(message);
    if (match) return rule.render(t, match);
  }

  return message;
};
