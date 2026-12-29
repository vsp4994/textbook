import { Icon } from '../components/Icon';
import type { SearchResult, SearchResultKind } from './types';

const KIND_ICONS: Record<SearchResultKind, string> = {
  list: 'ri-list-unordered',
  category: 'ri-folder-line',
  task: 'ri-task-line',
  entry: 'ri-file-text-line',
};

export interface SearchResultItemProps {
  result: SearchResult;
  onSelect: (result: SearchResult) => void;
}

export const SearchResultItem = ({ result, onSelect }: SearchResultItemProps) => {
  return (
    <button
      type="button"
      className="search-result-item"
      onClick={() => onSelect(result)}
    >
      <Icon name={KIND_ICONS[result.kind]} className="search-result-item__icon" />
      <span className="search-result-item__text">
        <span className="search-result-item__title">{result.title}</span>
        <span className="search-result-item__context" title={result.context}>
          {result.context}
        </span>
      </span>
      <Icon name="ri-arrow-right-up-line" className="search-result-item__go" />
    </button>
  );
};
