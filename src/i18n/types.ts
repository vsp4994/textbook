
export const LANGUAGES = ['en', 'fr'] as const;

export type Language = (typeof LANGUAGES)[number];

export interface LanguageMeta {
  label: string;
  nativeName: string;
  localeTag: string;
  browserTags: readonly string[];
}

export const LANGUAGE_META: Record<Language, LanguageMeta> = {
  en: {
    label: 'EN',
    nativeName: 'English',
    localeTag: 'en',
    browserTags: ['en'],
  },
  fr: {
    label: 'FR',
    nativeName: 'Français',
    localeTag: 'fr-FR',
    browserTags: ['fr'],
  },
};

export interface TranslateParams {
  [name: string]: string | number;
}

export const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
