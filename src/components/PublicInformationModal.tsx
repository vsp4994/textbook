import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n';
import { useTheme } from '../theme/ThemeContext';
import { Modal } from './Modal';

export type PublicPage = 'about' | 'privacy' | 'terms';

interface PublicInformationModalProps {
  page: PublicPage;
  onClose: () => void;
}

export const PublicInformationModal = ({ page, onClose }: PublicInformationModalProps) => {
  const { t, language } = useI18n();
  const { theme } = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const title = t(`legal.${page}`);
  const pageUrl = `${import.meta.env.BASE_URL}${language === 'fr' ? 'fr/' : ''}${page}.html?lang=${language}&theme=${theme}`;

  useEffect(() => {
    closeButtonRef.current?.focus();
    const handleMessage = (event: MessageEvent<unknown>) => {
      if (
        event.origin === window.location.origin &&
        event.source === frameRef.current?.contentWindow &&
        event.data === 'textbook:close-public-page'
      ) onClose();
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onClose]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = containerRef.current?.querySelectorAll<HTMLElement>('a[href], iframe, button');
    const first = controls?.[0];
    const last = controls?.[controls.length - 1];
    if (!first || !last) return;
    const shouldWrapBack = event.shiftKey && document.activeElement === first;
    const shouldWrapForward = !event.shiftKey && document.activeElement === last;
    if (!shouldWrapBack && !shouldWrapForward) return;
    event.preventDefault();
    (shouldWrapBack ? last : first).focus();
  };

  return (
    <div
      className="public-information"
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={handleKeyDown}
    >
      <Modal
        isOpen
        title={title}
        message=""
        onClose={onClose}
        onConfirm={onClose}
        actions={<button ref={closeButtonRef} type="button" className="btn btn-primary" onClick={onClose}>{t('common.close')}</button>}
      >
        <a href={pageUrl} target="_blank" rel="noopener noreferrer">{t('legal.openPage')}</a>
        <iframe ref={frameRef} key={pageUrl} src={`${pageUrl}&embedded=1`} title={title} />
      </Modal>
    </div>
  );
};
