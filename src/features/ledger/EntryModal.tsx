import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n';
import { useHideFloatingSearch } from '../../search/FloatingSearchContext';
import { LedgerEntryActions } from './LedgerEntryActions';
import { EntryForm, type AddEntryFormInput, type EditEntryFormInput } from './LedgerForms';

export interface EntryModalControls {
  onClose: () => void;
  fallbackFocusRef: RefObject<HTMLElement | null>;
}

interface EntryModalProps extends EntryModalControls {
  title: ReactNode;
  formProps: AddEntryFormInput | EditEntryFormInput;
  onDelete?: () => void;
  confirmation?: ReactNode;
}

export const EntryModal = ({ title, formProps, onClose, fallbackFocusRef, onDelete, confirmation }: EntryModalProps) => {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const busy = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  useHideFloatingSearch(true);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previousFocus = document.activeElement;
    const fallbackFocus = fallbackFocusRef.current;
    const previousOverflow = document.body.style.overflow;
    const viewport = window.visualViewport;
    const updateViewport = () => {
      element.style.setProperty('--entry-viewport-height', `${viewport?.height ?? window.innerHeight}px`);
      element.style.setProperty('--entry-viewport-top', `${viewport?.offsetTop ?? 0}px`);
    };
    updateViewport();
    viewport?.addEventListener('resize', updateViewport);
    viewport?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    document.body.style.overflow = 'hidden';
    // Older browsers use cancel events; newer close watchers also honor closedby.
    element.setAttribute('closedby', 'none');
    element.showModal();
    heading.current?.focus();
    return () => {
      viewport?.removeEventListener('resize', updateViewport);
      viewport?.removeEventListener('scroll', updateViewport);
      window.removeEventListener('resize', updateViewport);
      element.close();
      document.body.style.overflow = previousOverflow;
      // Deletion can remove the opener later in this same React commit.
      queueMicrotask(() => {
        const target = previousFocus instanceof HTMLElement && previousFocus.isConnected
          ? previousFocus : fallbackFocus;
        if (target?.isConnected) target.focus({ preventScroll: true });
      });
    };
  }, [fallbackFocusRef]);

  const handleSavingChange = (isPending: boolean) => {
    busy.current = isPending;
    setIsSaving(isPending);
  };
  const close = () => {
    if (!busy.current && !confirmation) onClose();
  };

  return (
    <dialog ref={dialog} className="ledger-entry-modal" aria-labelledby={titleId}
      aria-busy={isSaving} onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.target instanceof Element && event.target.closest('dialog') !== event.currentTarget) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
        }
        if (event.key !== 'Tab' || confirmation) return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href], [tabindex="0"]',
        )).filter((control) => control.tabIndex >= 0 && control.getClientRects().length > 0 &&
          !control.closest('[inert]') && !control.matches(':disabled'));
        const first = controls[0];
        const last = controls.at(-1);
        if (!first || !last) {
          event.preventDefault();
          heading.current?.focus();
          return;
        }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}>
      <div className="ledger-entry-modal__content">
        <header className="ledger-entry-modal__header">
          <h3 ref={heading} id={titleId} tabIndex={-1}>{title}</h3>
          <div className="ledger-entry-modal__actions">
            {onDelete && <LedgerEntryActions onDelete={onDelete} isDisabled={isSaving} />}
            <button type="button" className="btn btn-outline ledger-entry-modal__close"
              aria-label={t('common.close')} title={t('common.close')} disabled={isSaving} onClick={close}>
              <Icon name="ri-close-line" />
            </button>
          </div>
        </header>
        <EntryForm {...formProps} onCancel={close} onSavingChange={handleSavingChange} />
      </div>
      {confirmation}
    </dialog>
  );
};
