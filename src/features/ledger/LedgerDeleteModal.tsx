import { useEffect, useId, useRef, useState } from 'react';
import { Modal } from '../../components/Modal';
import { useI18n } from '../../i18n';
import { LedgerError } from './ledgerModel';

interface LedgerDeleteModalProps {
  title: string;
  message: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export const LedgerDeleteModal = ({ title, message, onClose, onConfirm }: LedgerDeleteModalProps) => {
  const { t } = useI18n();
  const messageId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const isPending = useRef(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    const previousFocus = document.activeElement;
    // A native child dialog stays above an entry dialog and makes it inert.
    element?.showModal();
    cancel.current?.focus();
    return () => {
      element?.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  const close = () => { if (!isPending.current) onClose(); };
  const confirmDeletion = async () => {
    if (isPending.current) return;
    isPending.current = true;
    dialog.current?.focus();
    setIsDeleting(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (failure: unknown) {
      setError(failure instanceof LedgerError ? failure.message : t('ledger.saveError'));
    } finally {
      isPending.current = false;
      setIsDeleting(false);
    }
  };
  const submit = () => { void confirmDeletion(); };

  return (
    <dialog
      ref={dialog}
      className="ledger-delete-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-label={title}
      aria-describedby={messageId}
      aria-busy={isDeleting}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
        if (event.key !== 'Tab') return;
        event.preventDefault();
        if (!isPending.current) {
          const next = event.target === cancel.current ? confirm.current : cancel.current;
          next?.focus();
        }
      }}
    >
      <Modal isOpen title={title} message={message} type="danger" onClose={close} onConfirm={submit}
        actions={(
          <>
            <button ref={cancel} type="button" className="btn btn-secondary" disabled={isDeleting} onClick={close}>
              {t('common.cancel')}
            </button>
            <button ref={confirm} type="button" className="btn btn-danger" disabled={isDeleting} onClick={submit}>
              {t('common.delete')}
            </button>
          </>
        )}>
        <p id={messageId}>{message}</p>
        {error && <p role="alert">{error}</p>}
      </Modal>
    </dialog>
  );
};
