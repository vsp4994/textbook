import { SearchResultItem } from './SearchResultItem';
import type { SearchResult } from './types';
import { useI18n } from '../i18n';

export interface SearchResultsListProps {
  results: SearchResult[];
  query: string;
  onSelect: (result: SearchResult) => void;
}

export const SearchResultsList = ({ results, query, onSelect }: SearchResultsListProps) => {
  const { t } = useI18n();
  if (results.length === 0) {
    return (
      <div className="search-results search-results--empty">
        <div className="search-results__empty">{t('search.noResults', { query })}</div>
      </div>
    );
  }

  return (
    <div className="search-results">
      <div className="search-results__scroll">
        {results.map((result) => (
          <SearchResultItem
            key={`${result.kind}-${result.id}`}
            result={result}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
};
