import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import type { TodoItemProps } from '../types/todoItem.types';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { useDropdownFlip } from '../../hooks';
import { useI18n } from '../../i18n';
import { createPortal } from 'react-dom';
import { Modal } from '../Modal';

// Returns the URL when the description is EXACTLY one link — a bare URL
// (https://...), a markdown autolink (<https://...>), or an inline markdown
// link ([label](https://...)). Anything else (other text, extra links, or an
// empty description) returns null so the task keeps its normal editable
// title. Only http(s) is recognised, which is what copy-URL produces.
const getLinkOnlyUrl = (description: string): string | null => {
  const trimmed = description.trim();
  const autolink = /^<((?:https?):\/\/[^\s<>]+)>$/.exec(trimmed);
  if (autolink) return autolink[1];
  const inlineLink = /^\[[^\]]*\]\(((?:https?):\/\/[^\s)]+)\)$/.exec(trimmed);
  if (inlineLink) return inlineLink[1];
  return /^(?:https?):\/\/[^\s<>]+$/.test(trimmed) ? trimmed : null;
};

export const TodoItem: React.FC<TodoItemProps> = ({
  item,
  showCheckboxes,
  categoryId,
  focusInputId,
  setFocusInputId,
  searchTarget,
  openDropdownId,
  onUpdateTodo,
  onDeleteTodo,
  onAddTodoAfter,
  setOpenDropdownId,
  onMoveTodo,
  onPasteTodoLines,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const chipTextRef = useRef<HTMLSpanElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const descriptionCopyTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [descriptionCopied, setDescriptionCopied] = useState(false);
  const [descriptionModalOpen, setDescriptionModalOpen] = useState(false);
  const [descriptionModalView, setDescriptionModalView] = useState<'preview' | 'edit'>('preview');
  // While the user types a name into a link-only task's (empty) title, keep
  // the editable input instead of swapping to the link on the first character,
  // which would drop focus mid-typing. Cleared on blur.
  const [titleEditing, setTitleEditing] = useState(false);
  const [descriptionTruncated, setDescriptionTruncated] = useState(false);
  const [pendingPaste, setPendingPaste] = useState<{
    tasks: string[];
    singleLine: string;
  } | null>(null);
  const { t } = useI18n();

  // Opens the task 3-dot menu upward (instead of downward) when it would
  // otherwise spill past the bottom of the viewport — see useDropdownFlip.
  const { ref: dropdownRef, flip: dropdownFlip } = useDropdownFlip(
    openDropdownId === item.id
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (descriptionCopyTimerRef.current) window.clearTimeout(descriptionCopyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!descriptionModalOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDescriptionModalOpen(false);
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [descriptionModalOpen]);

  useEffect(() => {
    if (focusInputId === item.id && inputRef.current) {
      inputRef.current.focus();
      setFocusInputId(null);
    }
  }, [focusInputId, item.id, setFocusInputId]);

  useLayoutEffect(() => {
    if (searchTarget?.focusTodoId === item.id && rootRef.current) {
      rootRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [item.id, searchTarget]);

  // Whether the single-line description chip truncates its text. The ellipsis
  // and the fade in the chip's right corner are only relevant when the
  // description doesn't fit — a ResizeObserver keeps the fade synced with the
  // available width (and with the text itself), mirroring the expand detection.
  useLayoutEffect(() => {
    const el = chipTextRef.current;
    if (!el) {
      setDescriptionTruncated(false);
      return;
    }
    const update = () => setDescriptionTruncated(el.scrollWidth > el.clientWidth + 1);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [item.description]);

  // A task counts as a real task once it has a description. The blank
  // placeholders created by "Add task" (empty title AND empty description) are
  // the only ones auto-deleted when left blank; a task carrying a description
  // must survive a blank title so clearing the title to retype it can't
  // destroy the task (see handleTitleBlur / handleTitleKeyDown / handlePasteCancel).
  const hasDescription = Boolean(item.description && item.description.trim());

  const handleCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onUpdateTodo(item.id, () => ({ completed: e.target.checked }));
  };

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onUpdateTodo(item.id, () => ({ title: e.target.value }));
  };
  const handleTitlePaste = async (
    e: React.ClipboardEvent<HTMLInputElement>
  ): Promise<void> => {
    e.preventDefault();
    const input = e.currentTarget;

    let pastedText =
      e.clipboardData.getData('text/plain') || e.clipboardData.getData('text');
    if (!pastedText) {
      try {
        pastedText = await navigator.clipboard.readText();
      } catch {
        return;
      }
    }

    const pastedTasks = pastedText
      .split(/\r\n|\r|\n/)
      .map((title) => title.trim())
      .filter(Boolean);

    if (!categoryId || pastedTasks.length < 2) return;

    const start = input.selectionStart ?? item.title.length;
    const end = input.selectionEnd ?? start;

    const combinedText =
      item.title.slice(0, start) +
      pastedText +
      item.title.slice(end);

    setPendingPaste({
      tasks: combinedText
        .split(/\r\n|\r|\n/)
        .map((title) => title.trim())
        .filter(Boolean),
      singleLine: combinedText.replace(/[\r\n]+/g, ' ').trim(),
    });
  };

  const handlePasteAsTasks = () => {
    if (!pendingPaste || !categoryId) return;

    onPasteTodoLines(item.id, categoryId, pendingPaste.tasks);
    setPendingPaste(null);
  };

  const handlePasteAsOneLine = () => {
    if (!pendingPaste) return;

    onUpdateTodo(item.id, () => ({
      title: pendingPaste.singleLine,
    }));

    setPendingPaste(null);
  };

  const handlePasteCancel = () => {
    setPendingPaste(null);

    // Only the blank placeholder (no description) is removed on cancel — a task
    // with a description must not be lost just because its title is blank.
    if (!item.title.trim() && !hasDescription) {
      onDeleteTodo(item.id);
    }
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!item.title.trim()) {
        // Pressing Enter on a blank title only removes the fresh empty
        // placeholder; a task with a description is kept (no destructive
        // delete, and no new task is inserted after an empty title).
        if (!hasDescription) {
          onDeleteTodo(item.id);
        }
      } else {
        onAddTodoAfter(categoryId || '', item.id);
      }
    }
  };

  const handleTitleBlur = () => {
    if (pendingPaste) return;

    // Auto-remove only the blank placeholder that has no content. If the task
    // has a description, a cleared title simply stays blank when the user
    // clicks elsewhere — the task (and its description) must survive the edit.
    if (!item.title.trim() && !hasDescription) {
      onDeleteTodo(item.id);
    }
  };

  // When the whole description is a single link, the title becomes a pure
  // primary-colored link (see .todo-title-link) that opens the URL in a new
  // tab. It stays an editable input while the description editor is open (the
  // rename path via the "Show description" button), while the title is empty,
  // and while it is actively being typed (titleEditing).
  const descriptionLinkUrl = getLinkOnlyUrl(item.description);
  const showLinkTitle = Boolean(
    descriptionLinkUrl && !descriptionModalOpen && !titleEditing && item.title.trim()
  );

  // When a task's title is cleared (it still carries a description), the input
  // shows "Untitled" instead of the fresh-task hint, so it's clear the task
  // still exists under an empty name rather than reading as a blank row.
  const titlePlaceholder =
    hasDescription && !item.title.trim() ? t('task.untitled') : t('task.namePlaceholder');

  const handleDescriptionChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onUpdateTodo(item.id, () => ({ description: e.target.value }));
  };

  const openDescriptionModal = (
    view: 'preview' | 'edit',
    e: React.MouseEvent<HTMLButtonElement>
  ) => {
    e.stopPropagation();
    setOpenDropdownId(null);
    setDescriptionModalView(view);
    setDescriptionModalOpen(true);
  };

  const handleMoreToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(openDropdownId === item.id ? null : item.id);
  };

  const handleAddDescriptionClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    openDescriptionModal('edit', e);
  };

  const getCopyText = (): string => item.title || '';

  const handleStarClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onUpdateTodo(item.id, (t) => ({ starred: !t.starred }));
  };

  // Shared clipboard write used by the task-menu Copy (title) and the
  // textarea Copy (description) buttons. Falls back to execCommand for
  // non-secure contexts (e.g. plain http).
  const copyTextToClipboard = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        /* ignore clipboard errors */
      }
    }
  };

  const handleCopyClick = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(null);
    const text = getCopyText();
    if (!text) return;

    await copyTextToClipboard(text);

    setCopied(true);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
  };

  const handleDescriptionCopyClick = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const text = item.description || '';
    if (!text) return;

    await copyTextToClipboard(text);

    setDescriptionCopied(true);
    if (descriptionCopyTimerRef.current) window.clearTimeout(descriptionCopyTimerRef.current);
    descriptionCopyTimerRef.current = window.setTimeout(() => setDescriptionCopied(false), 1500);
  };

  const handleMoveClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(null);
    onMoveTodo(item.id);
  };

  const handleDeleteClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(null);
    // Delete immediately without a confirmation modal.
    onDeleteTodo(item.id);
  };

  return (
      <div
      key={item.id}
      ref={rootRef}
        className={`todo-item${descriptionModalOpen ? ' is-description-open' : ''}${hasDescription ? ' has-description' : ''}${searchTarget?.shouldHighlight && searchTarget.focusTodoId === item.id ? ' search-result-highlight' : ''}`}
    >
      <div className="todo-row">
        {showCheckboxes && (
          <input
            type="checkbox"
            className="todo-checkbox"
            checked={item.completed}
            onChange={handleCheckboxChange}
          />
        )}

        {showLinkTitle ? (
          <div className="todo-title-link-wrap">
            <a
              className={`todo-title-link${item.completed ? ' completed' : ''}`}
              href={descriptionLinkUrl ?? '#'}
              target="_blank"
              rel="noopener noreferrer"
              title={t('task.openLinkTitle', { url: descriptionLinkUrl ?? '' })}
            >
              {item.title}
            </a>
          </div>
        ) : (
          <input
            id={`input-${item.id}`}
            ref={inputRef}
            type="text"
            className={`todo-title-input ${item.completed ? 'completed' : ''}`}
            value={item.title}
            placeholder={titlePlaceholder}
            onChange={handleTitleChange}
            onKeyDown={handleTitleKeyDown}
            onFocus={() => setTitleEditing(true)}
            onBlur={() => {
              setTitleEditing(false);
              handleTitleBlur();
            }}
            onPaste={handleTitlePaste}
          />
        )}

        {hasDescription && (
          <button
            className="icon-btn secondary"
            type="button"
            onClick={(e) => openDescriptionModal('preview', e)}
            aria-haspopup="dialog"
            title={t('task.openDescription')}
            aria-label={t('task.openDescription')}
          >
            <Icon name="ri-eye-line" />
          </button>
        )}

        <div className="todo-row__actions">
          <button
            className={`icon-btn star-icon-btn ${item.starred && !item.completed ? 'is-starred' : ''}`}
            onClick={handleStarClick}
            title={
              item.starred
                ? item.completed
                  ? t('task.unstarChecked')
                  : t('task.unstar')
                : t('task.star')
            }
          >
            <Icon name={item.starred ? 'ri-star-fill' : 'ri-star-line'} />
          </button>

          <div
            ref={dropdownRef}
            className={`dropdown todo-menu ${openDropdownId === item.id ? 'open' : ''}${openDropdownId === item.id && dropdownFlip ? ' flip-up' : ''}`}
          >
            <button
              className="icon-btn secondary"
              type="button"
              onClick={handleMoreToggle}
              title={t('task.moreActions')}
              aria-label={t('task.moreActions')}
            >
              <Icon name="ri-more-2-fill" />
            </button>
            <div className="dropdown-menu todo-menu__dropdown">
              {/* Copy (title, from the menu) is only offered for tasks without
                  a description — those with one get a Copy button inside the
                  description textarea instead, so it isn't duplicated here. */}
              {!hasDescription && (
                <button type="button" onClick={handleCopyClick} disabled={!getCopyText()}>
                  {copied ? t('common.copied') : t('common.copy')}
                </button>
              )}
              {!hasDescription && (
                <button type="button" onClick={handleAddDescriptionClick}>
                  {t('task.addDescription')}
                </button>
              )}
              <button type="button" onClick={handleMoveClick}>
                <Icon name="ri-drag-move-2-line" />
                <span style={{ marginLeft: '8px' }}>{t('task.moveTo')}</span>
              </button>
              <button type="button" className="delete-action" onClick={handleDeleteClick}>
                {t('common.delete')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {hasDescription && !descriptionLinkUrl && (
        <button
          type="button"
          className="todo-description-chip"
          onClick={(e) => openDescriptionModal('preview', e)}
          aria-haspopup="dialog"
          title={t('task.openDescription')}
          aria-label={t('task.openDescription')}
        >
          <span ref={chipTextRef} className="todo-description-chip__text">
            {item.description}
          </span>
          {descriptionTruncated && <span className="todo-description-chip__fade" aria-hidden="true" />}
        </button>
      )}

      {descriptionModalOpen && createPortal(
        <div
          className="task-description-modal-overlay"
          role="presentation"
          onClick={() => setDescriptionModalOpen(false)}
        >
          <div
            className="task-description-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`task-description-title-${item.id}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="task-description-modal__header">
              <h3 id={`task-description-title-${item.id}`}>
                {item.title || t('task.untitled')}
              </h3>
              <button
                type="button"
                className="icon-btn secondary"
                onClick={() => setDescriptionModalOpen(false)}
                title={t('task.closeDescription')}
                aria-label={t('task.closeDescription')}
              >
                <Icon name="ri-close-line" />
              </button>
            </div>

            {descriptionModalView === 'edit' ? (
              <div className="task-description-modal__editor">
                <label htmlFor={`task-title-${item.id}`}>{t('link.titleLabel')}</label>
                <input
                  id={`task-title-${item.id}`}
                  type="text"
                  value={item.title}
                  placeholder={titlePlaceholder}
                  onChange={handleTitleChange}
                />
                <label htmlFor={`task-description-${item.id}`}>{t('task.descriptionLabel')}</label>
                <textarea
                  id={`task-description-${item.id}`}
                  value={item.description}
                  placeholder={t('task.addDescriptionPlaceholder')}
                  onChange={handleDescriptionChange}
                />
              </div>
            ) : (
              <div className="task-description-modal__preview">
                <ReactMarkdown remarkPlugins={[remarkBreaks, remarkGfm]}>
                  {item.description || t('task.nothingToPreview')}
                </ReactMarkdown>
              </div>
            )}

            <div className="task-description-modal__actions">
              <div className="task-description-modal__view-actions">
                <button
                  type="button"
                  className={`btn ${descriptionModalView === 'preview' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setDescriptionModalView('preview')}
                >
                  {t('task.preview')}
                </button>
                <button
                  type="button"
                  className={`btn ${descriptionModalView === 'edit' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setDescriptionModalView('edit')}
                >
                  {t('task.edit')}
                </button>
              </div>
              <button
                type="button"
                className="btn btn-secondary task-description-modal__copy"
                onClick={handleDescriptionCopyClick}
                disabled={!hasDescription}
              >
                <Icon name={descriptionCopied ? 'ri-check-line' : 'ri-file-copy-line'} />
                {descriptionCopied ? t('common.copied') : t('task.copyContent')}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      {pendingPaste && createPortal(
        <Modal
          isOpen
          onClose={handlePasteCancel}
          title={t('task.pasteTitle')}
          message={t('task.pasteMessage', { count: pendingPaste.tasks.length })}
          onConfirm={handlePasteAsTasks}
          actions={
            <div style={{ display: 'flex', gap: '0.5rem', flexDirection: 'column', marginTop: '1rem' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handlePasteAsTasks}
              >
                {t('task.addTasks', { count: pendingPaste.tasks.length })}
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={handlePasteAsOneLine}
              >
                {t('task.pasteAsOneLine')}
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={handlePasteCancel}
              >
                {t('common.cancel')}
              </button>
            </div>
          }
        />,
        document.body
      )}
    </div>
  );
};
