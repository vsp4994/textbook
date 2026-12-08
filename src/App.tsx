import { type ChangeEvent, type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Category as CategoryComponent, EmptyState, Icon, Modal, MoveModal, ReorderList, SaveLinkModal, StarredList, Toast, TodoItem, type ToastSeverity } from './components';
import { useDocument, type UseDocumentReturn } from './hooks/useDocument';
import { useHorizontalSwipe, useIsMobileDevice, useTextPrompt } from './hooks';
import { useKeyboardShortcuts } from './keyboard';
import { DriveSyncProvider, useDriveSync } from './sync/DriveSyncContext';
import { MAX_DEPTH, STARRED_LIST_ID, type AppDocument, type Category, type TodoItemType, type TodoList } from './types';
import type { ModalConfig } from './components/types/todoItem.types';
import {
  clampCategoryTitle,
  clampListTitle,
  collectStarredItems,
  countTodoItems,
  deleteCategoryRecursive,
  deleteCheckedTodoItems,
  deleteTodoItem,
  findCategoryById,
  MAX_LIST_TITLE_LENGTH,
  updateCategoriesRecursive,
  updateTodoItems,
} from './utils/categoryUtils';
import {
  buildMoveModel,
  getCategoryTitlePath,
  moveCategory,
  moveTask,
  type MoveEntity,
  type MoveOutcome,
  type MoveTarget,
} from './utils/moveUtils';
import { generateUUID } from './utils/uuid';
import { SyncPanel } from './components/SyncPanel';
import type { SearchNavigationTarget, SearchResult } from './search';
import { createImportedList } from './importTextbookJson';
import { buildLinkDestinationSections } from './utils/linkDestinations';
import type { LinkDestinationNode } from './utils/linkDestinations';
import { readSharedLinkPayload } from './utils/sharedLink';
import {
  I18nProvider,
  localizeErrorMessage,
  useI18n,
  type TFunction,
} from './i18n';

interface ToastState {
  severity: ToastSeverity;
  message: ReactNode;
  /** Changes on every show so the Toast remounts (resetting its dismiss timer). */
  id: number;
}

// Locates a todo by its globally-unique id across every list — the Starred view
// spans all lists, so a task can live in any of them. Returns the live object
// reference (no mutation) so callers can inspect the pre-mutation state.
const findTodoAcrossLists = (lists: TodoList[], todoId: string): TodoItemType | null => {
  for (const list of lists) {
    const walk = (categories: Category[]): TodoItemType | null => {
      for (const category of categories) {
        const found = category.items.find((item) => item.id === todoId);
        if (found) return found;
        const nested = walk(category.subcategories);
        if (nested) return nested;
      }
      return null;
    };
    const found = walk(list.categories);
    if (found) return found;
  }
  return null;
};

// Destination part of the success toast after a move, e.g. "Groceries / Daily"
// (a category inside a list) or "the top level of "Daily"" (a Main Category
// move). Titles are wrapped in <em class="toast-title"> so the toast renders
// them emphasised and lets them wrap across multiple lines instead of
// truncating, even on small screens.
const describeMoveDestTitle = (
  t: TFunction,
  target: MoveTarget,
  document: AppDocument
): ReactNode => {
  const list = document.lists.find((l) => l.id === target.listId);
  const listTitle = list?.title ?? t('move.dest.fallbackList');
  if (target.kind === 'list-root') {
    return <em className="toast-title">{t('move.dest.topLevel', { list: listTitle })}</em>;
  }
  const path = getCategoryTitlePath(list?.categories ?? [], target.categoryId);
  const categoryTitle = path[path.length - 1] ?? t('move.dest.fallbackCategory');
  return (
    <em className="toast-title">
      {categoryTitle} / {listTitle}
    </em>
  );
};

// Replaces a single {{placeholder}} in a translated template with a rich
// ReactNode (e.g. the destination <em> inside the move toast). Plain string
// `t()` covers every other interpolation need.
const interpolateRichNode = (
  template: string,
  placeholder: string,
  value: ReactNode
): ReactNode => {
  const parts = template.split(`{{${placeholder}}}`);
  if (parts.length < 2) return template;
  return (
    <>
      {parts[0]}
      {value}
      {parts.slice(1).join(`{{${placeholder}}}`)}
    </>
  );
};

interface AppContentProps {
  document: UseDocumentReturn;
}

const AppContent = ({ document }: AppContentProps) => {
  const {
    doc,
    activeListId,
    getCurrentDocument,
    isLoading,
    isDbAvailable,
    ownerUserId,
    setActiveListId,
    updateDocument,
  } = document;

  const [focusInputId, setFocusInputId] = useState<string | null>(null);
  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
  const [modalConfig, setModalConfig] = useState<ModalConfig>({
    isOpen: false,
    type: 'info',
    title: '',
    message: '',
    onConfirm: () => undefined,
  });
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  const [tabMenuPos, setTabMenuPos] = useState({ top: 0, left: 0 });
  const tabOptionsRef = useRef<HTMLButtonElement>(null);
  const tabMenuRef = useRef<HTMLDivElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);

  const importFileInputRef = useRef<HTMLInputElement>(null);

  // Direction-aware slide for the mobile list switch — see the comparison below.
  const [prevActiveListId, setPrevActiveListId] = useState(activeListId);
  const [slideFrom, setSlideFrom] = useState<'left' | 'right'>('right');

  // Floating toast (success/error/info) shown transiently at the bottom of the
  // view — e.g. the "Task completed" confirmation when a task is checked from
  // the Starred view. The Toast component owns its dismiss timer; App only
  // decides when to show one.
  const [toast, setToast] = useState<ToastState | null>(null);

  // Reveal target for search navigation (see handleSearchNavigate). UI-only:
  // never persisted, cleared right after the view has expanded/scrolled once.
  const [searchReveal, setSearchReveal] = useState<SearchNavigationTarget | null>(null);
  const searchRevealTokenRef = useRef(0);

  const showToast = useCallback((severity: ToastSeverity, message: ReactNode) => {
    setToast({ severity, message, id: Date.now() });
  }, []);

  const hideToast = useCallback(() => setToast(null), []);

  const { t } = useI18n();

  const scheduleSearchRevealClear = (delayMs: number): void => {
    if (searchRevealClearTimerRef.current !== null) {
      window.clearTimeout(searchRevealClearTimerRef.current);
    }
    searchRevealClearTimerRef.current = window.setTimeout(() => {
      setSearchReveal(null);
      searchRevealClearTimerRef.current = null;
    }, delayMs);
  };

  // Pending category-title prompt (replacement for the native prompt()).
  type CategoryPromptState =
    | { kind: 'root' }
    | { kind: 'subcategory'; parentCategory: Category };
  const [categoryPrompt, setCategoryPrompt] = useState<CategoryPromptState | null>(null);

  // Pending list-title prompt (Add List / Rename List), same themed-modal
  // pattern as the category prompt so native prompt() is gone entirely.
  type ListPromptState =
    | { kind: 'add' }
    | { kind: 'rename'; list: TodoList };
  const [listPrompt, setListPrompt] = useState<ListPromptState | null>(null);

  // "Move to ..." destination picker. Closing the modal (or completing a move)
  // clears this; the model (destination sections + entity title) is rebuilt from
  // the live document each time the picker opens so it is always in sync.
  const [moveEntity, setMoveEntity] = useState<MoveEntity | null>(null);
  const [saveLinkState, setSaveLinkState] = useState<{
    url: string;
    title: string;
    documentId: string;
    ownerUserId: string | null;
  } | null>(null);
  const [isSavingLink, setIsSavingLink] = useState(false);
  const isSavingLinkRef = useRef(false);
  const moveModel = useMemo(
    () => (doc && moveEntity ? buildMoveModel(moveEntity, doc) : null),
    [doc, moveEntity]
  );
  const linkDestinationSections = useMemo(
    () => buildLinkDestinationSections(doc?.lists ?? []),
    [doc]
  );
  const shareProcessedRef = useRef(false);
  const searchRevealClearTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (searchRevealClearTimerRef.current !== null) {
      window.clearTimeout(searchRevealClearTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (isLoading || !doc || shareProcessedRef.current) return;

    const parameters = new URLSearchParams(window.location.search);
    const hasShareParameters =
      parameters.has('shared_title') ||
      parameters.has('shared_text') ||
      parameters.has('shared_url');
    if (!hasShareParameters) {
      shareProcessedRef.current = true;
      return;
    }

    shareProcessedRef.current = true;
    const sharedLink = readSharedLinkPayload(window.location.search);
    parameters.delete('shared_title');
    parameters.delete('shared_text');
    parameters.delete('shared_url');
    const cleanedUrl = `${window.location.pathname}${
      parameters.toString() ? `?${parameters.toString()}` : ''
    }${window.location.hash}`;
    window.history.replaceState(window.history.state, '', cleanedUrl);

    if (!sharedLink) {
      window.setTimeout(() => showToast('error', t('link.invalid')), 0);
      return;
    }

    window.setTimeout(
      () =>
        setSaveLinkState({
          url: sharedLink.url,
          title: sharedLink.title,
          documentId: doc.documentId,
          ownerUserId,
        }),
      0
    );
  }, [doc, isLoading, ownerUserId, showToast, t]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.tab-options')) {
        setTabMenuOpen(false);
      }
    };

    // Listen in the capture phase: task-action buttons (delete/copy/star) call
    // stopPropagation(), which would otherwise prevent this bubble-phase
    // listener from firing and leave the tab-options-menu open.
    window.document.addEventListener('click', handleClickOutside, true);
    return () => window.document.removeEventListener('click', handleClickOutside, true);
  }, []);

  useEffect(() => {
    const handleDropdownClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      // Only the currently-open dropdown (the one with `.open`) may keep its
      // menu open. Checking `.open` (instead of any `.dropdown`/`.btn-add-task`)
      // means clicking e.g. a category's "add task" (+) button — which lives
      // inside its own `.dropdown` — still closes a task menu that is open.
      if (!target.closest('.dropdown.open')) {
        setOpenDropdownId(null);
      }
    };

    // Listen in the capture phase: the task/category action buttons (copy,
    // delete, star, more-toggle, category toggles, ...) call stopPropagation(),
    // which would otherwise prevent this bubble-phase listener from firing and
    // leave the task-options dropdown open when clicking elsewhere.
    window.document.addEventListener('click', handleDropdownClickOutside, true);
    return () => window.document.removeEventListener('click', handleDropdownClickOutside, true);
  }, []);

  // Keep the active tab pill visible in the horizontally scrollable tab strip.
  // Runs only when the active list changes (tab tap or finger swipe) — including
  // the initial load — so the user always sees the current list in the nav bar.
  // It compares viewport-relative rects (correct regardless of offsetParent)
  // and scrolls ONLY the strip (never the page), and only when the active pill
  // is actually cut off, so manual left/right touch scrolling of the strip is
  // never interrupted.
  useEffect(() => {
    const tabList = tabListRef.current;
    const activeTab = tabList?.querySelector<HTMLElement>('.tab-item.active');
    if (!tabList || !activeTab) return;

    const listRect = tabList.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();
    const padding = 8; // breathing room, mirrors the strip's 8px gap
    if (tabRect.left < listRect.left) {
      tabList.scrollBy({ left: tabRect.left - listRect.left - padding, behavior: 'smooth' });
    } else if (tabRect.right > listRect.right) {
      tabList.scrollBy({ left: tabRect.right - listRect.right + padding, behavior: 'smooth' });
    }
  }, [activeListId]);

  const handleImportJson = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = ''; // Allows selecting the same file again.
    if (!file) return;

    const startingDocumentId = document.getCurrentDocument()?.documentId;
    if (!startingDocumentId) {
      showToast('error', t('import.docNotReady'));
      return;
    }

    try {
      const rawJson: unknown = JSON.parse(await file.text());
      const { list, taskCount, skippedDuplicates } = createImportedList(rawJson);

      // Read the latest document after the async file read, not a stale `doc`.
      const latestDocument = document.getCurrentDocument();
      if (!latestDocument || latestDocument.documentId !== startingDocumentId) {
        throw new Error('Your active document changed during import. Please try again.');
      }

      // Single non-destructive document mutation, handled by useDocument's
      // existing IndexedDB persistence and Google Drive dirty/sync logic.
      setActiveListId(list.id);
      updateDocument({
        ...latestDocument,
        lists: [...latestDocument.lists, list],
        activeListId: list.id,
      });

      const skipped = skippedDuplicates
        ? t('import.duplicatesSkipped', { count: skippedDuplicates })
        : '';
      showToast(
        'success',
        t('import.successToast', {
          count: taskCount,
          list: list.title,
          skipped,
        })
      );
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : 'Could not import JSON.';
      showToast('error', localizeErrorMessage(t, rawMessage));
    }
  };

  const getActiveList = (): TodoList | undefined =>
    doc?.lists.find((list) => list.id === activeListId);

  // The Starred view is a synthetic "list" (no TodoList row owns this id), so it
  // is never persisted as a real active list — switching to it is purely
  // in-memory navigation. While in this view the item/category mutation handlers
  // below must target the todo's actual list instead of a single idle
  // `activeListId` that no list matches. Because todo/category ids are
  // globally-unique UUIDs, running an updater across every list only ever
  // mutates the one matching entry; every other list is an untouched no-op.
  const starredView = activeListId === STARRED_LIST_ID;
  const inActiveList = starredView ? () => true : (listId: string) => listId === activeListId;

  // All starred todos across every list, recomputed whenever the document
  // changes (updates are immutable, so any mutation replaces `doc`).
  const starredEntries = useMemo(() => (doc ? collectStarredItems(doc.lists) : []), [doc]);

  // At least one real list exists. The Starred tab and the list-settings
  // (reorder) button are only useful once there's a list to act on, so both
  // are hidden until the first list is created.
  const hasLists = doc ? doc.lists.length > 0 : false;

  // Developer-only diagnostics for the list-options menu footer. Visible when
  // running the local dev server or when signed in as the maintainer, so it
  // can be checked while developing without being exposed to other users.
  const { currentUser } = useDriveSync();
  const showDocDiagnostics =
    import.meta.env.DEV || currentUser?.emailAddress === 'vsp4994@gmail.com';

  // The Import JSON feature is available only in local development and for the
  // maintainer account.
  const showImportFeature =
    import.meta.env.DEV || currentUser?.emailAddress === 'vsp4994@gmail.com';

  // Size / JSON-line / task-count of the document backing the app. Recomputed
  // only when `doc` changes (updates are immutable, so any mutation replaces
  // `doc`). Pretty-printed so "lines" matches how a saved .json file looks.
  const docDiagnostics = useMemo(() => {
    if (!doc) return null;
    const json = JSON.stringify(doc);
    return {
      sizeKb: (new Blob([json]).size / 1024).toFixed(2),
      lines: JSON.stringify(doc, null, 2).split('\n').length,
      tasks: countTodoItems(doc.lists),
    };
  }, [doc]);

  // Decide which side the entering list view slides in from. Nav order is
  // Starred, then each list in order — the same order used by the horizontal
  // swipe navigation — so a finger swipe RIGHT (to the previous list) makes the
  // view appear to come from the LEFT, and a swipe LEFT (next list) from the
  // RIGHT. Uses React's render-time "previous value" pattern (sets state during
  // render, guarded by the changed-id comparison) so the modifier class is on
  // the wrapper from its very first paint and the CSS animation starts on the
  // correct side. Edge cases (initial load where prevIndex is -1, deleted list,
  // newly added list) fall back to the default "from the right" slide.
  if (activeListId !== prevActiveListId) {
    const navIds = [STARRED_LIST_ID, ...(doc?.lists.map((list) => list.id) ?? [])];
    const prevIndex = navIds.indexOf(prevActiveListId);
    const nextIndex = navIds.indexOf(activeListId);
    setSlideFrom(nextIndex >= prevIndex ? 'right' : 'left');
    setPrevActiveListId(activeListId);
  }

  const handleStarredClick = () => {
    setOpenDropdownId(null);
    setTabMenuOpen(false);
    setActiveListId(STARRED_LIST_ID);
  };

  const handleAddList = () => {
    if (!doc) return;
    setListPrompt({ kind: 'add' });
  };

  const confirmAddList = (rawTitle: string) => {
    if (!doc) return;

    const newList: TodoList = {
      id: generateUUID(),
      title: clampListTitle(rawTitle),
      categories: [],
    };

    setActiveListId(newList.id);
    updateDocument({
      ...doc,
      lists: [...doc.lists, newList],
      activeListId: newList.id,
    });
  };

  const handleDeleteList = (listId: string) => {
    if (!doc) return;

    const target = doc.lists.find((list) => list.id === listId);
    if (!target) return;

    // Close the tab-options-menu so it doesn't linger behind the modal
    setTabMenuOpen(false);

    setModalConfig({
      isOpen: true,
      type: 'danger',
      title: t('modal.deleteList.title', { title: target.title }),
      message: t('modal.deleteList.message', { title: target.title }),
      onConfirm: () => {
        const remainingLists = doc.lists.filter((list) => list.id !== listId);
        const fallbackListId = remainingLists[0]?.id ?? '';

        setActiveListId(fallbackListId);
        updateDocument({
          ...doc,
          lists: remainingLists,
          activeListId: fallbackListId,
        });
      },
      confirmLabel: t('modal.confirmDelete'),
      cancelLabel: t('modal.noKeep'),
    });
  };

  const handleEditList = (listId: string) => {
    if (!doc) return;
    const target = doc.lists.find((list) => list.id === listId);
    if (!target) return;

    // Close the tab-options-menu so it doesn't linger behind the modal.
    setTabMenuOpen(false);
    setListPrompt({ kind: 'rename', list: target });
  };

  const confirmRenameList = (listId: string, rawTitle: string) => {
    if (!doc) return;
    updateDocument({
      ...doc,
      lists: doc.lists.map((list) =>
        list.id === listId ? { ...list, title: clampListTitle(rawTitle) } : list
      ),
    });
  };

  const confirmAddRootCategory = (rawTitle: string) => {
    if (!doc) return;

    const newCategory: Category = {
      id: generateUUID(),
      title: clampCategoryTitle(rawTitle),
      collapsed: true,
      showCheckboxes: true,
      sortCheckedToBottom: false,
      items: [],
      subcategories: [],
      depth: 1,
    };

    updateDocument({
      ...doc,
      lists: doc.lists.map((list) =>
        list.id === activeListId
          ? { ...list, categories: [...list.categories, newCategory] }
          : list
      ),
    });
  };

  const handleAddRootCategory = () => {
    if (!doc) return;
    setCategoryPrompt({ kind: 'root' });
  };

  const handleUpdateCategory = (
    categoryId: string,
    mutation: (category: Category) => Partial<Category>
  ) => {
    if (!doc) return;

    updateDocument({
      ...doc,
      lists: doc.lists.map((list) =>
        inActiveList(list.id)
          ? {
            ...list,
            categories: updateCategoriesRecursive(list.categories, categoryId, mutation),
          }
          : list
      ),
    });
  };

  const handleDeleteCategory = (categoryId: string, title: string) => {
    if (!doc) return;

    setOpenDropdownId(null);
    setModalConfig({
      isOpen: true,
      type: 'danger',
      title: t('modal.deleteCategory.title'),
      message: t('modal.deleteCategory.message', { title }),
      onConfirm: () => {
        updateDocument({
          ...doc,
          lists: doc.lists.map((list) =>
            list.id === activeListId
              ? {
                ...list,
                categories: deleteCategoryRecursive(list.categories, categoryId),
              }
              : list
          ),
        });
      },
      confirmLabel: t('modal.confirmDelete'),
      cancelLabel: t('modal.noKeep'),
    });
  };

  const handleDeleteAllChecked = (categoryId: string, title: string) => {
    if (!doc) return;

    setOpenDropdownId(null);
    setModalConfig({
      isOpen: true,
      type: 'danger',
      title: t('modal.deleteChecked.title'),
      message: t('modal.deleteChecked.message', { title }),
      onConfirm: () => {
        updateDocument({
          ...doc,
          lists: doc.lists.map((list) =>
            list.id === activeListId
              ? {
                ...list,
                categories: deleteCheckedTodoItems(list.categories, categoryId),
              }
              : list
          ),
        });
      },
      confirmLabel: t('modal.confirmDelete'),
      cancelLabel: t('modal.noKeep'),
    });
  };

  const confirmAddSubcategory = (parent: Category, rawTitle: string) => {
    if (!doc) return;

    const newSubcategory: Category = {
      id: generateUUID(),
      title: clampCategoryTitle(rawTitle),
      collapsed: true,
      showCheckboxes: parent.showCheckboxes,
      sortCheckedToBottom: parent.sortCheckedToBottom,
      items: [],
      subcategories: [],
      depth: parent.depth + 1,
    };

    handleUpdateCategory(parent.id, (category) => ({
      subcategories: [...category.subcategories, newSubcategory],
    }));
  };

  const handleAddSubcategory = (parentCategory: Category) => {
    if (parentCategory.depth >= MAX_DEPTH) {
      alert(t('category.nestingLimit', { level: MAX_DEPTH }));
      return;
    }

    setCategoryPrompt({ kind: 'subcategory', parentCategory });
  };

  const handleUpdateTodo = (
    todoId: string,
    mutation: (item: TodoItemType) => Partial<TodoItemType>
  ) => {
    if (!doc) return;

    // Checking a task while in the Starred view must not leave the view. It just
    // confirms the completion with a floating toast; the now-completed item drops
    // out of the starred list on the next render (collectStarredItems excludes
    // completed todos). Detect the unchecked → checked transition by applying the
    // mutation to the live todo and comparing its completed flag.
    if (starredView) {
      const target = findTodoAcrossLists(doc.lists, todoId);
      if (target && mutation(target).completed === true && !target.completed) {
        showToast('success', t('task.completedToast'));
      }
    }

    updateDocument({
      ...doc,
      lists: doc.lists.map((list) =>
        inActiveList(list.id)
          ? {
            ...list,
            categories: updateTodoItems(list.categories, todoId, mutation),
          }
          : list
      ),
    });
  };

  const handleDeleteTodo = (todoId: string) => {
    if (!doc) return;

    updateDocument({
      ...doc,
      lists: doc.lists.map((list) =>
        inActiveList(list.id)
          ? {
            ...list,
            categories: deleteTodoItem(list.categories, todoId),
          }
          : list
      ),
    });
  };

  // --- "Move to ..." destination picker ---

  const handleMoveTodo = (todoId: string) => {
    setOpenDropdownId(null);
    setMoveEntity({ kind: 'task', todoId });
  };

  const handleMoveCategory = (categoryId: string) => {
    setOpenDropdownId(null);
    setMoveEntity({ kind: 'category', categoryId });
  };

  // Applies the move to the document, redirects to the destination list,
  // reveals the moved entity (expanding collapsed ancestors, same UI-only
  // mechanism as search navigation), and confirms with a success toast.
  const handleMoveConfirm = (target: MoveTarget) => {
    if (!doc || !moveEntity || !moveModel) return;

    let outcome: MoveOutcome;
    try {
      outcome =
        moveEntity.kind === 'task'
          ? moveTask(doc, moveEntity.todoId, target)
          : moveCategory(doc, moveEntity.categoryId, target);
    } catch (error) {
      showToast(
        'error',
        localizeErrorMessage(
          t,
          error instanceof Error ? error.message : 'This move is not allowed.'
        )
      );
      return;
    }

    setMoveEntity(null);
    setOpenDropdownId(null);
    setActiveListId(outcome.targetListId);

    // Reveal the moved entity in its new home (see handleSearchNavigate). A
    // fresh token guarantees the destination categories expand once more even
    // if the user moves twice in a row to the same spot.
    const token = searchRevealTokenRef.current + 1;
    searchRevealTokenRef.current = token;
    setSearchReveal({
      token,
      listId: outcome.targetListId,
      expandCategoryIds: outcome.expandCategoryIds,
      focusCategoryId: outcome.focusCategoryId,
      focusTodoId: outcome.focusTodoId,
    });
    scheduleSearchRevealClear(0);

    updateDocument({ ...outcome.document, activeListId: outcome.targetListId }, true);

    showToast(
      'success',
      <>
        {moveEntity.kind === 'task' ? t('task.entityTask') : t('task.entityCategory')}{' '}
        <em className="toast-title">{moveModel.entityTitle}</em>{' '}
        {interpolateRichNode(
          t('task.movedToast'),
          'dest',
          describeMoveDestTitle(t, target, outcome.document)
        )}
      </>
    );
  };

  const handleSaveLink = (title: string, destination: LinkDestinationNode): void => {
    if (isSavingLinkRef.current || !saveLinkState) return;

    const latestDocument = getCurrentDocument();
    if (
      !latestDocument ||
      latestDocument.documentId !== saveLinkState.documentId ||
      ownerUserId !== saveLinkState.ownerUserId
    ) {
      showToast('error', t('link.documentChanged'));
      return;
    }

    const targetList = latestDocument.lists.find((list) => list.id === destination.listId);
    const targetCategory = targetList
      ? findCategoryById(targetList.categories, destination.categoryId)
      : null;
    if (!targetList || !targetCategory) {
      showToast('error', t('link.documentChanged'));
      return;
    }

    isSavingLinkRef.current = true;
    setIsSavingLink(true);
    try {
      const task: TodoItemType = {
        id: generateUUID(),
        title,
        description: saveLinkState.url,
        completed: false,
        starred: false,
      };
      const updatedLists = latestDocument.lists.map((list) =>
        list.id === targetList.id
          ? {
            ...list,
            categories: updateCategoriesRecursive(
              list.categories,
              targetCategory.id,
              (category) => ({ items: [...category.items, task] })
            ),
          }
          : list
      );

      setActiveListId(targetList.id);
      const token = searchRevealTokenRef.current + 1;
      searchRevealTokenRef.current = token;
      setSearchReveal({
        token,
        listId: targetList.id,
        expandCategoryIds: destination.categoryPath,
        focusTodoId: task.id,
        shouldHighlight: true,
      });
      updateDocument({
        ...latestDocument,
        lists: updatedLists,
        activeListId: targetList.id,
      });
      setSaveLinkState(null);
      scheduleSearchRevealClear(4000);
      showToast(
        'success',
        t('link.saveSuccess', {
          path: destination.breadcrumb.join(' / '),
          list: targetList.title,
        })
      );
    } catch {
      showToast('error', t('link.saveFailed'));
    } finally {
      isSavingLinkRef.current = false;
      setIsSavingLink(false);
    }
  };

  const handleAddTodoAfter = (categoryId: string, afterItemId: string) => {
    const newTodo: TodoItemType = {
      id: generateUUID(),
      title: '',
      description: '',
      completed: false,
      starred: false,
    };

    setFocusInputId(newTodo.id);

    handleUpdateCategory(categoryId, (category) => {
      const displayOrderedItems = [...category.items].reverse();
      const itemIndex = displayOrderedItems.findIndex((item) => item.id === afterItemId);
      const newItems = [...displayOrderedItems];
      newItems.splice(itemIndex + 1, 0, newTodo);
      return { items: newItems.reverse() };
    });
  };

  const handlePasteTodoLines = (
    todoId: string,
    categoryId: string,
    titles: string[]
  ) => {
    if (!doc || titles.length < 2) return;

    const newItems: TodoItemType[] = titles.slice(1).map((title) => ({
      id: generateUUID(),
      title,
      description: '',
      completed: false,
      starred: false,
    }));

    updateDocument({
      ...doc,
      lists: doc.lists.map((list) =>
        inActiveList(list.id)
          ? {
            ...list,
            categories: updateCategoriesRecursive(
              list.categories,
              categoryId,
              (category) => {
                const index = category.items.findIndex(
                  (item) => item.id === todoId
                );

                if (index === -1) return {};

                return {
                  items: [
                    ...category.items.slice(0, index),
                    ...[...newItems].reverse(),
                    { ...category.items[index], title: titles[0] },
                    ...category.items.slice(index + 1),
                  ],
                };
              }
            ),
          }
          : list
      ),
    });
  };

  const renderTodoItem = (
    item: TodoItemType,
    showCheckboxes: boolean,
    categoryId?: string,
    sortCheckedToBottom = false
  ): ReactNode => (
    <TodoItem
      key={item.id}
      item={item}
      showCheckboxes={showCheckboxes}
      sortCheckedToBottom={sortCheckedToBottom}
      categoryId={categoryId}
      focusInputId={focusInputId}
      setFocusInputId={setFocusInputId}
      searchTarget={searchReveal}
      openDropdownId={openDropdownId}
      onUpdateTodo={handleUpdateTodo}
      onDeleteTodo={handleDeleteTodo}
      onAddTodoAfter={handleAddTodoAfter}
      setOpenDropdownId={setOpenDropdownId}
      onMoveTodo={handleMoveTodo}
      onPasteTodoLines={handlePasteTodoLines}
    />
  );

  const renderCategory = (category: Category): ReactNode => (
    <CategoryComponent
      key={category.id}
      category={category}
      onUpdateCategory={handleUpdateCategory}
      onAddSubcategory={handleAddSubcategory}
      onDeleteCategory={handleDeleteCategory}
      onDeleteAllChecked={handleDeleteAllChecked}
      onMoveCategory={handleMoveCategory}
      openDropdownId={openDropdownId}
      setOpenDropdownId={setOpenDropdownId}
      setFocusInputId={setFocusInputId}
      searchTarget={searchReveal}
      renderTodoItem={renderTodoItem}
      renderCategory={renderCategory}
    />
  );

  const toggleTabMenu = () => {
    setTabMenuOpen((open) => !open);
  };

  const handleReorderLists = (reordered: TodoList[]) => {
    if (!doc) return;
    updateDocument({ ...doc, lists: reordered });
  };

  const handleTabClick = (listId: string) => {
    setActiveListId(listId);
    if (!doc) return;
    updateDocument({ ...doc, activeListId: listId }, false);
  };

  const handleSelectList = (listId: string) => {
    handleTabClick(listId);
    setTabMenuOpen(false);
  };

  // Search result → navigate to the entity's view. Purely UI: the active list
  // is switched in-memory only (same as the Starred view — never persisted), and
  // collapsed categories on the path are expanded once in session-only state so
  // the target becomes visible. The token makes each navigation a fresh reveal.
  const handleSearchNavigate = (result: SearchResult) => {
    if (!doc) return;
    const targetList = doc.lists.find((list) => list.id === result.listId);
    if (!targetList) return;

    setActiveListId(result.listId);
    setOpenDropdownId(null);

    if (result.kind === 'list') {
      setSearchReveal(null);
      return;
    }

    const token = searchRevealTokenRef.current + 1;
    searchRevealTokenRef.current = token;
    setSearchReveal({
      token,
      listId: result.listId,
      expandCategoryIds: result.categoryIds,
      focusCategoryId: result.kind === 'category' ? result.id : undefined,
      focusTodoId: result.todoId,
      shouldHighlight: true,
    });

    if (result.todoId) {
      // Focuses (and scrolls into view) the task's title input.
      setFocusInputId(result.todoId);
    }

    // Release the UI-only reveal once React has committed the expansion/scroll;
    // the expansion permanently flipped the categories' session-only fold state,
    // so nothing collapses back and no auto-scroll lingers.
    scheduleSearchRevealClear(4000);
  };

  const handleModalClose = () => {
    setModalConfig((currentConfig) => ({ ...currentConfig, isOpen: false }));
  };

  // Prompt for creating a new category/subcategory title. Reuses the existing
  // <Modal> with a themed text field as its children (no separate modal
  // component); the shared hook owns the field state, counter, and hints.
  // Must live before the `if (isLoading)` early return (hooks order).
  const categoryTitlePrompt = useTextPrompt({
    isOpen: categoryPrompt !== null,
    placeholder:
      categoryPrompt?.kind === 'subcategory'
        ? t('prompt.subcategoryTitle')
        : t('prompt.categoryTitle'),
    onConfirm: (value) => {
      if (categoryPrompt?.kind === 'subcategory') {
        confirmAddSubcategory(categoryPrompt.parentCategory, value);
      } else {
        confirmAddRootCategory(value);
      }
    },
    onClose: () => setCategoryPrompt(null),
  });

  // List-title prompt (Add List / Rename List), sharing the same hook + Modal.
  const listTitlePrompt = useTextPrompt({
    isOpen: listPrompt !== null,
    initialValue: listPrompt?.kind === 'rename' ? listPrompt.list.title : '',
    placeholder: t('prompt.listTitle'),
    maxLength: MAX_LIST_TITLE_LENGTH,
    onConfirm: (value) => {
      if (listPrompt?.kind === 'rename') {
        confirmRenameList(listPrompt.list.id, value);
      } else {
        confirmAddList(value);
      }
    },
    onClose: () => setListPrompt(null),
  });

  // Position the tab-options reorder menu. Opens below the options button and
  // flips above it when the menu wouldn't fit below the viewport's bottom edge
  // (the same flip behavior as the task/category 3-dot menus, implemented per
  // menu in useDropdownFlip). The menu's real height is only known while it is
  // rendered, so it is positioned in a layout effect whenever it opens, and
  // re-positioned on scroll/resize while it stays open.
  useLayoutEffect(() => {
    if (!tabMenuOpen) return;
    const button = tabOptionsRef.current;
    const menu = tabMenuRef.current;
    if (!button || !menu) return;

    const position = () => {
      const buttonRect = button.getBoundingClientRect();
      const menuWidth = 260;
      const menuHeight = menu.offsetHeight;
      const gap = 4;
      const left = Math.max(
        8,
        Math.min(buttonRect.right - menuWidth, window.innerWidth - menuWidth - 8)
      );
      const fitsBelow =
        buttonRect.bottom + gap + menuHeight <= window.innerHeight - 8;
      const top = fitsBelow
        ? buttonRect.bottom + gap
        : Math.max(8, buttonRect.top - menuHeight - gap);
      setTabMenuPos({ top, left });
    };

    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [tabMenuOpen]);

  // --- Horizontal swipe navigation between lists (mobile devices only) ---
  // Swiping a finger left/right across the content opens the next/previous
  // list, following the same left-to-right order as the tabs (Starred, then
  // each list). Swipes that start on a text input/textarea are ignored so
  // editing is never interrupted; vertical scrolling is untouched because a
  // swipe only registers when horizontal travel clearly dominates. The gesture
  // is gated on the *device* (a real touch/mobile device) rather than the
  // viewport width, so a narrow desktop window never enables it.
  const isMobileDevice = useIsMobileDevice();
  const openAdjacentList = (direction: -1 | 1) => {
    if (!doc || doc.lists.length === 0) return;
    const navIds = [STARRED_LIST_ID, ...doc.lists.map((list) => list.id)];
    const targetId = navIds[navIds.indexOf(activeListId) + direction];
    if (targetId === undefined) return; // boundary — no adjacent list
    if (targetId === STARRED_LIST_ID) handleStarredClick();
    else handleTabClick(targetId);
  };
  const appBodyRef = useHorizontalSwipe({
    enabled:
      !isLoading &&
      isMobileDevice &&
      hasLists &&
      !modalConfig.isOpen &&
      !tabMenuOpen &&
      !openDropdownId &&
      !moveEntity &&
      !saveLinkState,
    onSwipeLeft: () => openAdjacentList(1),
    onSwipeRight: () => openAdjacentList(-1),
    shouldIgnoreTarget: (target) =>
      (target instanceof Element ? target : null)?.closest(
        'textarea, select, [contenteditable="true"], input:not(.todo-title-input)'
      ) != null,
  });

  // --- Keyboard shortcuts: switch lists on the web view (desktop devices) ---
  // ⌥⌘← / ⌥⌘→ (Alt+Meta+ArrowLeft/Right) opens the previous/next list, mirroring
  // the mobile swipe above so both inputs share the same nav order. Active only
  // on web (non-mobile) devices; the shortcut registry lives in `src/keyboard/`
  // so more shortcuts can be added there without touching App.
  useKeyboardShortcuts({
    handlers: {
      'navigation.nextList': () => openAdjacentList(1),
      'navigation.previousList': () => openAdjacentList(-1),
    },
    enabled:
      !isLoading &&
      !isMobileDevice &&
      hasLists &&
      !modalConfig.isOpen &&
      !tabMenuOpen &&
      !openDropdownId &&
      !moveEntity &&
      !saveLinkState,
  });

  if (isLoading) {
    return (
      <div className="app-container">
        <div className="empty-state">{t('common.loading')}</div>
      </div>
    );
  }

  const activeList = getActiveList();

  return (
    <div className="app-container">
      <nav className="app-header">
        <SyncPanel
          document={doc}
          isDbAvailable={isDbAvailable}
          onSearchNavigate={handleSearchNavigate}
        />
      </nav>

      <main ref={appBodyRef} className="app-body">
        {starredView ? (
          <div className={`starred-wrapper${slideFrom === 'left' ? ' slide-from-left' : ''}`}>
            <StarredList
              entries={starredEntries}
              onOpenList={handleTabClick}
              renderTodoItem={renderTodoItem}
            />
          </div>
        ) : activeList ? (
          <div
            key={activeListId}
            className={`list-wrapper${slideFrom === 'left' ? ' slide-from-left' : ''}`}
          >
            <div className="list-header-row">
              <span className="list-title">{activeList.title}</span>
              <button className="btn btn-outline" onClick={handleAddRootCategory} type="button">
                <Icon name="ri-add-line" />{t('app.addCategory')}
              </button>
            </div>

            {activeList.categories.length === 0 ? (
              <div className="empty-state">{t('app.emptyCategoryHint')}</div>
            ) : (
              <div className="categories-grid">
                {activeList.categories.map((category) => renderCategory(category))}
              </div>
            )}
          </div>
        ) : (
          <EmptyState
            icon="ri-book-open-line"
            title={t('app.empty.title')}
            subtitle={t('app.empty.subtitle')}
          />
        )}
      </main>

      <footer className="tab-navigation">
        {hasLists && (
          <button
            className={`tab-item starred-tab ${starredView ? 'active' : ''}`}
            onClick={handleStarredClick}
            type="button"
            title={t('app.starredTab', { count: starredEntries.length })}
          >
            <Icon name={starredView ? 'ri-star-fill' : 'ri-star-line'} className="starred-tab-icon" />
            <span className="starred-tab-label">{t('app.starred')}</span>
            <span className="starred-tab-label-count">
              {starredEntries.length}
            </span>
          </button>
        )}

        <div className="tab-list" ref={tabListRef}>
          {doc?.lists.map((list) => (
            <button
              key={list.id}
              className={`tab-item ${list.id === activeListId ? 'active' : ''}`}
              onClick={() => handleTabClick(list.id)}
              type="button"
            >
              {list.title}
              {/* <span>{list.title}<br /> <span className='tab-list-item-index'>{index + 1}</span></span> */}
            </button>
          ))}

          <button className="tab-item add-tab" onClick={handleAddList} type="button">
            <Icon name="ri-add-line" /> {t('app.addList')}
          </button>

          {showImportFeature && (
            <>
              <input
                ref={importFileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportJson}
                hidden
              />
              <button
                className="tab-item add-tab"
                type="button"
                title={t('app.importJsonTooltip')}
                onClick={() => importFileInputRef.current?.click()}
              >
                <Icon name="ri-file-upload-line" /> {t('app.importJson')}
              </button>
            </>
          )}
        </div>

        {hasLists && (
          <div className="tab-options">
            <button
              ref={tabOptionsRef}
              className="tab-options-button"
              onClick={toggleTabMenu}
              type="button"
              title={t('app.listOptions')}
            >
              <Icon name="ri-list-settings-line" />
            </button>


            {tabMenuOpen && doc && (
              <div
                ref={tabMenuRef}
                className="tab-options-menu"
                // The full-height list reads the menu's computed top through
                // --tab-menu-top so its max-height can fill the viewport below.
                style={{
                  top: tabMenuPos.top,
                  left: tabMenuPos.left,
                  '--tab-menu-top': `${tabMenuPos.top}px`,
                } as CSSProperties}
              >
                <div className="tab-options-menu-footer">{t('app.dragToReorder')}</div>
                {doc.lists.length === 0 ? (
                  <div className="tab-options-empty">{t('app.noListsYet')}</div>
                ) : (
                  <ReorderList
                    items={doc.lists}
                    getItemId={(list) => list.id}
                    renderItem={(list) => (
                      <>
                        <Icon name="ri-draggable" className="tab-options-drag reorder-handle" />
                        <button
                          className="tab-options-title"
                          onClick={() => handleSelectList(list.id)}
                          onPointerDown={(e) => e.stopPropagation()}
                          type="button"
                          title={t('app.goToList', { title: list.title })}
                        >
                          {list.title}
                        </button>
                        {list.id === activeListId && (
                          <Icon name="ri-check-line" className="tab-options-active" />
                        )}
                        <button
                          className="icon-btn primary"
                          onClick={() => handleEditList(list.id)}
                          onPointerDown={(e) => e.stopPropagation()}
                          type="button"
                          title={t('app.renameList')}
                        >
                          <Icon name="ri-pencil-line" />
                        </button>
                        <button
                          className="icon-btn danger"
                          onClick={() => handleDeleteList(list.id)}
                          onPointerDown={(e) => e.stopPropagation()}
                          type="button"
                          title={t('app.deleteList')}
                        >
                          <Icon name="ri-delete-bin-line" />
                        </button>
                      </>
                    )}
                    onReorder={handleReorderLists}
                    className="tab-options-list"
                    itemClassName="tab-options-item"
                  />
                )}

                {showDocDiagnostics && docDiagnostics && (
                  <div className="tab-options-menu-stats">
                    {t('app.diagnostics', {
                      sizeKb: docDiagnostics.sizeKb,
                      lines: docDiagnostics.lines,
                      tasks: docDiagnostics.tasks,
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </footer>

      {toast && (
        <Toast
          key={toast.id}
          severity={toast.severity}
          message={toast.message}
          onClose={hideToast}
        />
      )}

      <Modal
        isOpen={modalConfig.isOpen}
        onClose={handleModalClose}
        title={modalConfig.title}
        message={modalConfig.message}
        type={modalConfig.type}
        onConfirm={modalConfig.onConfirm}
        confirmLabel={modalConfig.confirmLabel}
        cancelLabel={modalConfig.cancelLabel}
      />

      <Modal
        isOpen={categoryPrompt !== null}
        onClose={() => setCategoryPrompt(null)}
        title={
          categoryPrompt?.kind === 'subcategory'
            ? t('modal.addSubcategory')
            : t('modal.addCategory')
        }
        message=""
        type="info"
        confirmLabel={t('common.save')}
        onConfirm={categoryTitlePrompt.onPrimary}
        confirmDisabled={!categoryTitlePrompt.canConfirm}
      >
        {categoryTitlePrompt.renderField()}
      </Modal>

      <Modal
        isOpen={listPrompt !== null}
        onClose={() => setListPrompt(null)}
        title={listPrompt?.kind === 'rename' ? t('modal.renameList') : t('modal.addList')}
        message=""
        type="info"
        confirmLabel={t('common.save')}
        onConfirm={listTitlePrompt.onPrimary}
        confirmDisabled={!listTitlePrompt.canConfirm}
      >
        {listTitlePrompt.renderField()}
      </Modal>

      {saveLinkState && (
        <SaveLinkModal
          url={saveLinkState.url}
          initialTitle={saveLinkState.title}
          sections={linkDestinationSections}
          isSaving={isSavingLink}
          onClose={() => setSaveLinkState(null)}
          onSave={handleSaveLink}
        />
      )}

      {moveModel && (
        <MoveModal
          title={t('modal.moveTo', { title: moveModel.entityTitle })}
          sections={moveModel.sections}
          onClose={() => setMoveEntity(null)}
          onMove={handleMoveConfirm}
        />
      )}
    </div>
  );
};

export default function App() {
  const document = useDocument();

  return (
    <I18nProvider>
      <DriveSyncProvider document={document}>
        <AppContent document={document} />
      </DriveSyncProvider>
    </I18nProvider>
  );
}
