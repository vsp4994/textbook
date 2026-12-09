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
  const descriptionRef = useRef<HTMLTextAreaElement | null>(null);
  const chipTextRef = useRef<HTMLSpanElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const descriptionCopyTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [descriptionCopied, setDescriptionCopied] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  // While the user types a name into a link-only task's (empty) title, keep
  // the editable input instead of swapping to the link on the first character,
  // which would drop focus mid-typing. Cleared on blur.
  const [titleEditing, setTitleEditing] = useState(false);
  const [descriptionScrollable, setDescriptionScrollable] = useState(false);
  const [descriptionTruncated, setDescriptionTruncated] = useState(false);
  const [pendingPaste, setPendingPaste] = useState<{
    tasks: string[];
    singleLine: string;
  } | null>(null);
  const previewDialogRef = useRef<HTMLDialogElement | null>(null);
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

  // Focus the description editor whenever it opens (via "Add Description" or
  // the description chip) so the user can start typing right away — but only
  // on devices with a hardware keyboard. On touch (coarse pointer) devices
  // auto-focus pops the software keyboard, which is wrong when the user opens
  // the description just to read/scroll; they tap the textarea to type.
  useEffect(() => {
    if (window.matchMedia('(pointer: coarse)').matches) return;
    if (descriptionOpen && descriptionRef.current) {
      descriptionRef.current.focus();
    }
  }, [descriptionOpen]);

  // The blur handler keeps the editor open when the user switches to another
  // app (see handleDescriptionBlur), so on returning to the app restore focus
  // to the textarea. The browser usually restores focus itself, but this
  // guarantees the user can resume typing in the (still open) description.
  // Skipped on touch devices: returning must not pop the software keyboard
  // again — the user taps the textarea to resume typing.
  useEffect(() => {
    if (window.matchMedia('(pointer: coarse)').matches) return;
    const handleWindowFocus = () => {
      if (descriptionOpen && descriptionRef.current && document.activeElement !== descriptionRef.current) {
        descriptionRef.current.focus();
      }
    };
    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [descriptionOpen]);

  // The expand button is only useful when the textarea has a scrollbar (text to
  // scroll), so only show it then. A ResizeObserver tracks the height change
  // between the collapsed 100px and expanded 400px editor, and the effect also
  // re-runs whenever the description text changes.
  useLayoutEffect(() => {
    const el = descriptionRef.current;
    if (!descriptionOpen || !el) {
      setDescriptionScrollable(false);
      return;
    }

    const update = () => setDescriptionScrollable(el.scrollHeight > el.clientHeight + 1);
    update();

    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [descriptionOpen, descriptionExpanded, item.description]);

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
    descriptionLinkUrl && !descriptionOpen && !titleEditing && item.title.trim()
  );

  // When a task's title is cleared (it still carries a description), the input
  // shows "Untitled" instead of the fresh-task hint, so it's clear the task
  // still exists under an empty name rather than reading as a blank row.
  const titlePlaceholder =
    hasDescription && !item.title.trim() ? t('task.untitled') : t('task.namePlaceholder');

  const handleDescriptionChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onUpdateTodo(item.id, () => ({ description: e.target.value }));
  };

  const handleDescriptionToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setDescriptionOpen((open) => !open);
  };

  const handleMoreToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(openDropdownId === item.id ? null : item.id);
  };

  const handleAddDescriptionClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpenDropdownId(null);
    // Always open. The editor hides itself on blur (click-away), matching the
    // way the title/notes input only shows while it's being edited.
    setDescriptionOpen(true);
  };

  const handleDescriptionBlur = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    if (previewDialogRef.current?.open) return;
    // Focusing the title to rename the task must not close the editor. For
    // pure-link tasks the title is only editable while the description stays
    // open (otherwise the title collapses back into the link), so keep the
    // editor open when focus moves into the title input — recognized via
    // relatedTarget, the element that just received focus. Other tasks keep
    // the existing click-away behavior unchanged.
    const nextFocusTarget = e.relatedTarget as Node | null;
    if (
      descriptionLinkUrl &&
      nextFocusTarget &&
      inputRef.current?.contains(nextFocusTarget)
    ) {
      return;
    }
    // The blur event fires both when the user clicks elsewhere in the app
    // (click-away) and when they switch to another app/window. Only the former
    // should close the editor: when the window itself loses focus,
    // document.hasFocus() is false, so keep the editor open so the user can
    // resume typing where they left off when they return to TextBook.
    if (!document.hasFocus()) return;

    // Collapse back to 100px so the next open always starts collapsed, and
    // close the editor (click-away) matching the title/notes input behavior.
    setDescriptionExpanded(false);
    setDescriptionOpen(false);
  };

  // Expands/collapses the description textarea between 100px and 400px. The
  // native drag handle is hidden (resize: none), so this floating button is the
  // expand control on all screen sizes, mirroring the notes textarea's button.
  const handleDescriptionExpandClick = () => {
    setDescriptionExpanded((expanded) => {
      // If there's nothing to scroll to and nothing expands, there's no reason
      // to show the expand affordance — dismiss the task menu instead.
      if (!expanded && descriptionRef.current && !descriptionScrollable) {
        setOpenDropdownId(null);
      }
      return !expanded;
    });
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

  // Copies the task's description from the open textarea editor. Rendered only
  // while the editor is open, so the button's pointerdown preventDefault keeps
  // focus in the textarea and stops the blur handler from closing the editor.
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
      className={`todo-item${descriptionOpen ? ' is-description-open' : ''}${hasDescription ? ' has-description' : ''}${searchTarget?.shouldHighlight && searchTarget.focusTodoId === item.id ? ' search-result-highlight' : ''}`}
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
            // Keep focus on the textarea while the eye is clicked so the blur
            // handler doesn't close (then reopen) the editor; the toggle below
            // is what decides open vs closed.
            onPointerDown={(e) => e.preventDefault()}
            onClick={handleDescriptionToggle}
            title={descriptionOpen ? t('task.hideDescription') : t('task.showDescription')}
            aria-label={descriptionOpen ? t('task.hideDescription') : t('task.showDescription')}
          >
            <Icon name="ri-quote-text" />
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

      {/* The chip is the collapsed state and the editor is the open state, so
          only one is ever visible. Clicking the chip opens the editor. (It is
          skipped for link-only tasks — their primary/underlined title already
          signals the linked description, and opening it is the quote button.) */}
      {hasDescription && !descriptionOpen && !descriptionLinkUrl && (
        <button
          type="button"
          className="todo-description-chip"
          // Keep focus on the textarea while the chip is clicked so the blur
          // handler doesn't close (then reopen) the editor.
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleDescriptionToggle}
          title={t('task.showDescription')}
        >
          <span ref={chipTextRef} className="todo-description-chip__text">
            {item.description}
          </span>
          {descriptionTruncated && <span className="todo-description-chip__fade" aria-hidden="true" />}
        </button>
      )}

      {descriptionOpen && (
        <div className="todo-description-wrap">
          <dialog ref={previewDialogRef} className="markdown-preview-dialog">
            <div className="markdown-preview-header">
              {/* Task title naming the preview — truncated with an ellipsis if
                  it's long, so the close button always stays in place. */}
              <span className="markdown-preview-title" title={item.title}>
                {item.title || t('task.preview')}
              </span>

              <form method="dialog">
                <button
                  type="submit"
                  className="icon-btn secondary"
                  title={t('task.closePreview')}
                  aria-label={t('task.closePreview')}
                >
                  <Icon name="ri-close-line" />
                </button>
              </form>
            </div>

            <div className="markdown-preview-content">
              <ReactMarkdown remarkPlugins={[remarkBreaks, remarkGfm]}>
                {item.description || t('task.nothingToPreview')}
              </ReactMarkdown>
            </div>
          </dialog>
          <textarea
            ref={descriptionRef}
            className={`todo-description${descriptionExpanded ? ' is-expanded' : ''}`}
            value={item.description}
            placeholder={t('task.addDescriptionPlaceholder')}
            onChange={handleDescriptionChange}
            onBlur={handleDescriptionBlur}
          />
          <div className="todo-description-actions">
            <button
              type="button"
              className="icon-btn secondary"
              title={t('task.previewMarkdown')}
              aria-label={t('task.previewMarkdown')}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => previewDialogRef.current?.showModal()}
            >
              <Icon name="ri-eye-line" />
            </button>
            {/* Copy is only offered for tasks that actually have a description
                to copy; empty editors get the task-menu Copy (title) instead. */}
            {hasDescription && (
              <button
                className="icon-btn secondary"
                type="button"
                title={descriptionCopied ? t('common.copied') : t('task.copyDescription')}
                aria-label={descriptionCopied ? t('common.copied') : t('task.copyDescription')}
                // Keep focus on the textarea while the copy button is clicked so
                // the blur handler doesn't close the editor; the pointerdown
                // preventDefault mirrors the description chip.
                onPointerDown={(e) => e.preventDefault()}
                onClick={handleDescriptionCopyClick}
              >
                <Icon name={descriptionCopied ? 'ri-check-line' : 'ri-file-copy-line'} />
              </button>
            )}
            <button
              className="icon-btn secondary"
              type="button"
              title={descriptionExpanded ? t('task.collapseDescription') : t('task.expandDescription')}
              aria-label={descriptionExpanded ? t('task.collapseDescription') : t('task.expandDescription')}
              // Keep focus on the textarea while the expand button is clicked so
              // the blur handler doesn't close the editor; the pointerdown
              // preventDefault mirrors the description chip.
              onPointerDown={(e) => e.preventDefault()}
              onClick={handleDescriptionExpandClick}
              style={{ display: descriptionScrollable ? undefined : 'none' }}
            >
              <Icon name={descriptionExpanded ? 'ri-collapse-vertical-line' : 'ri-expand-height-line'} />
            </button>
          </div>
        </div>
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
