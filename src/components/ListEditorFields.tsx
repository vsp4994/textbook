import type { ReactElement } from 'react';
import { useI18n, type TranslationKey } from '../i18n';
import type { ListColor } from '../types';
import { MAX_LIST_TITLE_LENGTH } from '../utils/categoryUtils';
import { Icon } from './Icon';

interface ListEditorFieldsProps {
  title: string;
  color: ListColor;
  onTitleChange: (title: string) => void;
  onColorChange: (color: ListColor) => void;
}

const LIST_COLORS: ListColor[] = [
  'red',
  'green',
  'blue',
  'yellow',
  'orange',
  'violet',
  'gray',
];

const LIST_COLOR_LABEL_KEYS: Record<ListColor, TranslationKey> = {
  blue: 'prompt.listColor.blue',
  gray: 'prompt.listColor.gray',
  green: 'prompt.listColor.green',
  orange: 'prompt.listColor.orange',
  red: 'prompt.listColor.red',
  violet: 'prompt.listColor.violet',
  yellow: 'prompt.listColor.yellow',
};

const isListColor = (value: string): value is ListColor =>
  LIST_COLORS.some((listColor) => listColor === value);

export const ListEditorFields = ({
  title,
  color,
  onTitleChange,
  onColorChange,
}: ListEditorFieldsProps): ReactElement => {
  const { t } = useI18n();

  return (
    <div className="list-editor-fields">
      <div className="modal-text-input-wrap">
        <input
          autoFocus
          className="modal-text-input"
          type="text"
          value={title}
          maxLength={MAX_LIST_TITLE_LENGTH}
          onChange={(event) => onTitleChange(event.target.value)}
          placeholder={t('prompt.listTitle')}
        />
        <span className="modal-text-input-counter">
          {title.length}/{MAX_LIST_TITLE_LENGTH}
        </span>
      </div>
      <div className="list-editor-color-row">
        <label htmlFor="list-color">{t('prompt.listColor')}</label>
        <div className="list-editor-color-control">
          <span
            className={`list-color-dot list-color-dot--${color}`}
            aria-hidden="true"
          />
          <select
            id="list-color"
            value={color}
            onChange={(event) => {
              if (isListColor(event.target.value)) onColorChange(event.target.value);
            }}
          >
            {LIST_COLORS.map((listColor) => (
              <option key={listColor} value={listColor}>
                {t(LIST_COLOR_LABEL_KEYS[listColor])}
              </option>
            ))}
          </select>
          <Icon name="ri-arrow-down-s-line" className="list-editor-color-chevron" />
        </div>
      </div>
      <p className="modal-text-input-hint">
        {t('prompt.maxCharacters', { count: MAX_LIST_TITLE_LENGTH })}
      </p>
    </div>
  );
};
