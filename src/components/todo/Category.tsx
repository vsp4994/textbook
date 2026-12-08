import React, { useLayoutEffect, useRef, useState } from 'react';
import { type Category as CategoryType, type TodoItemType } from '../../types';
import { Icon } from '../Icon';
import { Modal } from '../Modal';
import { useDropdownFlip, useMediaQuery, useTextPrompt, WEB_VIEW_QUERY } from '../../hooks';
import { clampCategoryTitle, countCategoryItems, hasAnyCompletedItems, uncheckAllItems, sortTodoItems, hasAnyStarredItems } from '../../utils';
import { useI18n } from '../../i18n';
import type { SearchNavigationTarget } from '../../search/types';

interface CategoryProps {
  category: CategoryType;
  onUpdateCategory: (categoryId: string, mutation: (cat: CategoryType) => Partial<CategoryType>) => void;
  onAddSubcategory: (category: CategoryType) => void;
  onDeleteCategory: (categoryId: string, title: string) => void;
  onDeleteAllChecked: (categoryId: string, title: string) => void;
  /** Opens the "Move to ..." destination picker for this category. */
  onMoveCategory: (categoryId: string) => void;
  openDropdownId: string | null;
  setOpenDropdownId: (id: string | null) => void;
  setFocusInputId: (id: string | null) => void;
  /** UI-only reveal target from search navigation (see App.handleSearchNavigate). */
  searchTarget?: SearchNavigationTarget | null;
  renderTodoItem: (
    item: TodoItemType,
    showCheckboxes: boolean,
    categoryId?: string,
    sortCheckedToBottom?: boolean
  ) => React.ReactNode;
  renderCategory: (category: CategoryType) => React.ReactNode;
}

export const Category: React.FC<CategoryProps> = ({
  category,
  onUpdateCategory,
  onAddSubcategory,
  onDeleteCategory,
  onDeleteAllChecked,
  onMoveCategory,
  openDropdownId,
  setOpenDropdownId,
  setFocusInputId,
  searchTarget,
  renderTodoItem,
  renderCategory,
}) => {
  const { t } = useI18n();
  const counts = countCategoryItems(category);
  const hasStarred = hasAnyStarredItems(category);

  // Opens the 3-dot settings menu upward (instead of downward) when it would
  // otherwise spill past the bottom of the viewport — see useDropdownFlip.
  const { ref: dropdownRef, flip: dropdownFlip } = useDropdownFlip(
    openDropdownId === category.id
  );

  // Session-only fold state. Clicking a category title opens/closes the
  // category for the current session WITHOUT persisting it; the persisted
  // `collapsed` value only changes through the "Keep open" dropdown option.
  const [uiCollapsed, setUiCollapsed] = useState(category.collapsed);

  // Desktop-only behavior: on the web view (>= 601px, see WEB_VIEW_QUERY) the
  // top-level (depth-1) categories are always rendered open. This is enforced
  // purely in the render output via `effectiveCollapsed` below — the underlying
  // `uiCollapsed` / persisted `collapsed` state is never touched, so the mobile
  // layout (and any saved "Keep open" preference) stays fully intact.
  const isWebView = useMediaQuery(WEB_VIEW_QUERY);
  const forceOpenOnWeb = isWebView && category.depth === 1;
  const effectiveCollapsed = forceOpenOnWeb ? false : uiCollapsed;

  // Rename prompt state (replaces native prompt(), which cannot cap length).
  const [isRenameOpen, setIsRenameOpen] = useState(false);

  // Rename dialog. Reuses the existing <Modal> with a themed text field as its
  // children; the hook pre-fills the current title and resets on each open.
  const renamePrompt = useTextPrompt({
    isOpen: isRenameOpen,
    initialValue: category.title,
    placeholder: t('prompt.categoryTitle'),
    onConfirm: (value) => {
      onUpdateCategory(category.id, () => ({ title: clampCategoryTitle(value) }));
    },
    onClose: () => setIsRenameOpen(false),
  });

  // Reset the session-only fold state whenever the persisted `collapsed`
  // changes (via "Keep open" or a drive sync) so the UI tracks the saved
  // preference. Uses the render-time adjustment pattern (React's documented
  // replacement for an effect here) to avoid cascading renders.
  const [persistedCollapsed, setPersistedCollapsed] = useState(category.collapsed);
  if (category.collapsed !== persistedCollapsed) {
    setPersistedCollapsed(category.collapsed);
    setUiCollapsed(category.collapsed);
  }

  // Search-reveal support (UI-only): when a search result points at this
  // category, expand it once per navigation (session-only, never persisted) and
  // scroll it into view when it is the focus target. Uses the same render-time
  // adjustment pattern as the persisted `collapsed` sync above.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [appliedRevealToken, setAppliedRevealToken] = useState(0);
  if (
    searchTarget &&
    searchTarget.token !== appliedRevealToken &&
    searchTarget.expandCategoryIds.includes(category.id)
  ) {
    setAppliedRevealToken(searchTarget.token);
    setUiCollapsed(false);
  }

  useLayoutEffect(() => {
    if (searchTarget?.focusCategoryId === category.id && rootRef.current) {
      rootRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [searchTarget, category.id]);

  const handleCategoryTitleClick = () => {
    setUiCollapsed((c) => !c);
  };

  const handleAddTaskClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const newTodoId = crypto.randomUUID();
    onUpdateCategory(category.id, (c) => ({
      items: [{
        id: newTodoId,
        title: '',
        description: '',
        completed: false,
        starred: false,
      }, ...c.items],
    }));
    // Open the category for the session so the freshly added task is visible,
    // without persisting the fold state.
    setUiCollapsed(false);
    setOpenDropdownId(null);
    setFocusInputId(newTodoId);
  };

  const handleDropdownToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(openDropdownId === category.id ? null : category.id);
  };

  const handleRenameClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(null);
    setIsRenameOpen(true);
  };

  const handleSortCheckedToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onUpdateCategory(category.id, (c) => ({ sortCheckedToBottom: !c.sortCheckedToBottom }));
    setOpenDropdownId(null);
  };

  const handleKeepOpenToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onUpdateCategory(category.id, (c) => ({ collapsed: !c.collapsed }));
    setOpenDropdownId(null);
  };

  const hasCheckedItems = category.showCheckboxes && hasAnyCompletedItems(category.items);

  const handleModeToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onUpdateCategory(category.id, (c) => ({ showCheckboxes: !c.showCheckboxes }));
    setOpenDropdownId(null);
  };

  const handleUncheckAllClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onUpdateCategory(category.id, (c) => ({
      items: uncheckAllItems(c.items)
    }));
    setOpenDropdownId(null);
  };

  const handleAddSubcategoryClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onAddSubcategory(category);
    setOpenDropdownId(null);
  };

  const handleMoveClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(null);
    onMoveCategory(category.id);
  };

  const handleDeleteCategoryClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onDeleteCategory(category.id, category.title);
    setOpenDropdownId(null);
  };

  const handleDeleteAllCheckedClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onDeleteAllChecked(category.id, category.title);
    setOpenDropdownId(null);
  };

  const handleTodoItemRender = (item: TodoItemType) => {
    return renderTodoItem(item, category.showCheckboxes, category.id, category.sortCheckedToBottom);
  };

  const handleSubcategoryRender = (sub: CategoryType) => {
    return renderCategory(sub);
  };

  const sortedItems = sortTodoItems([...category.items].reverse(), category.sortCheckedToBottom);

  const remainingCount = counts.total - counts.completed;
  let remainingIndicator;
  if (remainingCount > 0) {
    remainingIndicator = (
      <span className="category-count">
        · {t('category.left', { count: remainingCount })}
      </span>
    );
  } else if (counts.total !== 0) {
    remainingIndicator = <Icon name="ri-checkbox-circle-fill" className="checkmark" />;
  }

  return (
    <div key={category.id} ref={rootRef} className={`category-card depth-${category.depth}${openDropdownId === category.id ? ' dropdown-open' : ''}${searchTarget?.shouldHighlight && searchTarget.focusCategoryId === category.id ? ' search-result-highlight' : ''}`}>
      <div className="category-header">
        <div className="category-meta">
          <button className="category-header-title-button" onClick={handleCategoryTitleClick} type='button'>
            {/* Main (depth-1) categories are always open in the web view
                (forceOpenOnWeb), so there is nothing to fold — hide the chevron
                there. Deeper categories still fold in the web view and keep it. */}
            {!forceOpenOnWeb && (
              <Icon
                name={effectiveCollapsed ? "ri-arrow-right-s-line" : "ri-arrow-down-s-line"}
                className="fold-icon"
              />
            )}
            <span className="category-title">{category.title}</span>
            {hasStarred && <Icon name="ri-star-fill" className="category-star-icon" />}
            {remainingIndicator}
          </button>
        </div>

        <div
          ref={dropdownRef}
          className={`dropdown ${openDropdownId === category.id ? 'open' : ''}${openDropdownId === category.id && dropdownFlip ? ' flip-up' : ''}`}
        >
          <button className="btn btn-add-task" onClick={handleAddTaskClick} type='button'>
            <Icon name="ri-add-circle-fill" className="icon-primary" />
          </button>
          <button
            className="btn btn-dropdown-toggle"
            onClick={handleDropdownToggle}
            type='button'
          >
            <Icon name="ri-settings-5-line" />
          </button>
          <div className="dropdown-menu">
            <button onClick={handleRenameClick} type='button'>
              {t('category.rename')}
            </button>
            {!forceOpenOnWeb && (
              <button onClick={handleKeepOpenToggle} type='button'>
                <Icon name={category.collapsed ? "ri-checkbox-blank-line" : "ri-checkbox-fill"} />
                <span style={{ marginLeft: '8px' }}>{t('category.keepOpen')}</span>
              </button>
            )}
            {category.showCheckboxes && (
              <button onClick={handleSortCheckedToggle} type='button'>
                <Icon name={category.sortCheckedToBottom ? "ri-checkbox-fill" : "ri-checkbox-blank-line"} />
                <span style={{ marginLeft: '8px' }}>{t('category.showCheckedAtBottom')}</span>
              </button>
            )}
            <button onClick={handleModeToggle} disabled={hasCheckedItems} type='button'>
              {category.showCheckboxes ? t('category.hideCheckboxes') : t('category.showCheckboxes')}<br />
              {hasCheckedItems && (
                <span className="mode-toggle-note">
                  {t('category.uncheckAllToHide')}
                </span>
              )}
            </button>
            {category.showCheckboxes && hasCheckedItems && (
              <button onClick={handleUncheckAllClick} type='button'>
                {t('category.uncheckAll')}
              </button>
            )}
            <button disabled={category.depth >= 3} onClick={handleAddSubcategoryClick} type='button'>
              {t('category.addSubcategory')}
            </button>
            <button onClick={handleMoveClick} type='button'>
              <Icon name="ri-drag-move-2-line" />
              <span style={{ marginLeft: '8px' }}>{t('category.moveTo')}</span>
            </button>
            {hasCheckedItems && (
              <button className="delete-action" onClick={handleDeleteAllCheckedClick} type='button'>
                {t('category.deleteAllChecked')}
              </button>
            )}
            <button className="delete-action" onClick={handleDeleteCategoryClick} type='button'>
              {t('category.deleteCategory')}
            </button>
          </div>
        </div>
      </div>

      {/* The body stays mounted and animates its height (grid-template-rows
          0fr <-> 1fr) so folding reads as a smooth open/close on every depth,
          instead of the content popping in/out. `inert` keeps the folded
          content out of the tab order and clicks while collapsed. */}
      <div className={`category-body${effectiveCollapsed ? ' is-collapsed' : ''}`}>
        {/* Dedicated collapse wrapper with NO padding of its own. The outer
            .category-body collapses the track via 0fr; this wrapper collapses
            its own track via 0fr + overflow: hidden so the folded height is
            truly 0 even though .category-body__inner keeps its 8px padding. */}
        <div className="category-body__collapse" inert={effectiveCollapsed}>
          <div className="category-body__inner">
            {sortedItems.map(handleTodoItemRender)}
            {category.subcategories.map(handleSubcategoryRender)}
          </div>
        </div>
      </div>

      <Modal
        isOpen={isRenameOpen}
        onClose={() => setIsRenameOpen(false)}
        title={t('modal.renameCategory')}
        message=""
        type="info"
        confirmLabel={t('common.save')}
        onConfirm={renamePrompt.onPrimary}
        confirmDisabled={!renamePrompt.canConfirm}
      >
        {renamePrompt.renderField()}
      </Modal>
    </div>
  );
};
