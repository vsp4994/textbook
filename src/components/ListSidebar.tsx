import { useEffect, useRef, type ReactElement } from 'react';
import { useMediaQuery, WEB_VIEW_QUERY } from '../hooks/useMediaQuery';
import { useI18n } from '../i18n';
import { STARRED_LIST_ID, type TodoList } from '../types';

interface ListSidebarProps {
  lists: TodoList[];
  activeListId: string;
  starredCount: number;
  onSelectList: (listId: string) => void;
  onSelectStarred: () => void;
}

export const ListSidebar = ({
  lists,
  activeListId,
  starredCount,
  onSelectList,
  onSelectStarred,
}: ListSidebarProps): ReactElement => {
  const { t } = useI18n();
  const isWebView = useMediaQuery(WEB_VIEW_QUERY);
  const navigationRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!isWebView) return;
    const navigation = navigationRef.current;
    const selected = navigation?.querySelector<HTMLButtonElement>('[aria-current="page"]');
    if (!navigation || !selected) return;

    const navigationBounds = navigation.getBoundingClientRect();
    const selectedBounds = selected.getBoundingClientRect();
    if (selectedBounds.top < navigationBounds.top) {
      navigation.scrollTop += selectedBounds.top - navigationBounds.top;
    } else if (selectedBounds.bottom > navigationBounds.bottom) {
      navigation.scrollTop += selectedBounds.bottom - navigationBounds.bottom;
    }
  }, [activeListId, isWebView]);

  return (
    <aside className="list-sidebar">
      <div className="list-sidebar__heading">
        <h2>{t('app.yourLists')}</h2>
        <span className="list-sidebar__count">{lists.length}</span>
      </div>
      <nav ref={navigationRef} className="list-sidebar__navigation" aria-label={t('app.yourLists')}>
        {lists.length > 0 && (
          <button
            type="button"
            className="list-sidebar__item list-sidebar__starred"
            aria-current={activeListId === STARRED_LIST_ID ? 'page' : undefined}
            onClick={onSelectStarred}
          >
            <span className="list-sidebar__symbol" aria-hidden="true">☆</span>
            <span className="list-sidebar__title">{t('app.starred')}</span>
            <span className="list-sidebar__count">{starredCount}</span>
          </button>
        )}
        {lists.map((list) => (
          <button
            key={list.id}
            type="button"
            className="list-sidebar__item"
            aria-current={list.id === activeListId ? 'page' : undefined}
            onClick={() => onSelectList(list.id)}
            title={list.title}
          >
            <span className={`list-color-dot list-color-dot--${list.color}`} aria-hidden="true" />
            <span className="list-sidebar__title">{list.title}</span>
            {list.id === activeListId && <span aria-hidden="true">›</span>}
          </button>
        ))}
        {lists.length === 0 && <p className="list-sidebar__empty">{t('app.noListsYet')}</p>}
      </nav>
      <span
        className="app-version list-sidebar__version"
        title={import.meta.env.DEV ? 'dev_mode' : t('app.version', { version: __APP_VERSION__ })}
      >
        {import.meta.env.DEV ? 'dev_mode' : `v${__APP_VERSION__}`}
      </span>
    </aside>
  );
};
