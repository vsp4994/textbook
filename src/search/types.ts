

export type SearchResultKind = 'list' | 'category' | 'task';

export interface SearchResult {
  kind: SearchResultKind;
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

export interface SearchNavigationTarget {
  /** Monotonic per-navigation token so each reveal expands only once. */
  token: number;
  listId: string;
  expandCategoryIds: string[];
  focusCategoryId?: string;
  focusTodoId?: string;
  shouldHighlight?: boolean;
}
