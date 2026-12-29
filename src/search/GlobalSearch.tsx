import { createPortal } from 'react-dom';
import type { AppDocument } from '../types';
import { SearchBar } from './SearchBar';
import { SearchResultsList } from './SearchResultsList';
import { SearchToggleButton } from './SearchToggleButton';
import type { SearchResult } from './types';
import { useGlobalSearch } from './useGlobalSearch';
import { useLedgerSearch, type LedgerSearchOptions } from './useLedgerSearch';
import { useI18n } from '../i18n';
import { useKeyboardShortcuts } from '../keyboard';
import { useMediaQuery, WEB_VIEW_QUERY } from '../hooks/useMediaQuery';

export interface GlobalSearchProps extends LedgerSearchOptions {
  document: AppDocument | null;
  onNavigate: (result: SearchResult) => void;
  mobileSearchContainer: HTMLElement | null;
}

/**
 * Organism — the whole search feature. Renders the desktop header toggle or
 * the mobile toggle anchored to the bottom navigation and,
 * once opened, a full-screen overlay: a full-width search bar on top and a
 * scrollable results dropdown filling the rest of the screen with light
 * padding. Picking a result calls onNavigate and hides the search UI.
 *
 * The overlay is rendered through a portal into `document.body`: it is mounted
 * inside the sticky `.app-header` (which forms a stacking context), so without
 * the portal the bottom tab bar would paint above it. Portaling to the body
 * lets the overlay's z-index compete in the root stacking context and cover
 * every screen element (header, content, and bottom nav) while searching.
 */
export const GlobalSearch = ({ document, onNavigate, mobileSearchContainer, getLedgerSearchAccess }: GlobalSearchProps) => {
  const { t } = useI18n();
  const isWebView = useMediaQuery(WEB_VIEW_QUERY);
  const { isOpen, query, results, open, close, handleQueryChange, handleSelect } = useGlobalSearch({
    document,
    onNavigate,
  });
  const ledgerSearch = useLedgerSearch(isOpen, query, getLedgerSearchAccess);
  const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  useKeyboardShortcuts({
    handlers: {
      [isMac ? 'search.openMac' : 'search.openWindows']: () => {
        const hasOpenDialog = globalThis.document.querySelector('[role="dialog"], dialog[open], .modal-overlay') !== null;
        if (!isOpen && !hasOpenDialog) open();
      },
    },
    ignoreEditableTargets: false,
  });

  return (
    <div className="global-search">
      {isWebView ? (
        <SearchToggleButton isOpen={isOpen} onToggle={isOpen ? close : open} />
      ) : createPortal(
        <SearchToggleButton
          isOpen={isOpen}
          onToggle={isOpen ? close : open}
          className="search-floating-button"
        />,
        mobileSearchContainer ?? globalThis.document.body
      )}

      {isOpen &&
        createPortal(
          <div
            className="global-search__overlay"
            onClick={close}
            role="dialog"
            aria-modal="true"
            aria-label={t('search.ariaLabel')}
          >
            <div className="global-search__panel" onClick={(e) => e.stopPropagation()}>
              <SearchBar value={query} onChange={handleQueryChange} onClose={close} />
              {ledgerSearch.isLoading && <p role="status">{t('common.loading')}</p>}
              {ledgerSearch.hasError && <p role="alert">{t('search.ledgerError')}</p>}
              {query.trim() && (!ledgerSearch.isLoading || results.length > 0) && (
                <SearchResultsList results={[...results, ...ledgerSearch.results]} query={query} onSelect={handleSelect} />
              )}
            </div>
          </div>,
          globalThis.document.body
        )}
    </div>
  );
};
