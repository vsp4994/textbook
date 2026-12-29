

export type SearchResultKind = 'list' | 'category' | 'task' | 'entry';

interface ListSearchResult {
  kind: Exclude<SearchResultKind, 'entry'>;
  id: string;
  listId: string;
  title: string;
  context: string;
  /**
   * Category ids from the list root down to (and including) the owning/matched
   * category — used by App to reveal the target. Empty for list results.
   */
  categoryIds: string[];
  todoId?: string;
}

export interface LedgerSearchResult {
  kind: 'entry';
  id: string;
  accountId: string;
  ownerKey: string;
  title: string;
  context: string;
}

export type SearchResult = ListSearchResult | LedgerSearchResult;

export interface SearchNavigationTarget {
  /** Monotonic per-navigation token so each reveal expands only once. */
  token: number;
  listId: string;
  expandCategoryIds: string[];
  focusCategoryId?: string;
  focusTodoId?: string;
  shouldHighlight?: boolean;
}
