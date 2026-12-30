import { createPortal } from 'react-dom';
import { useFloatingSearchVisibility } from './FloatingSearchContext';
import { SearchToggleButton } from './SearchToggleButton';

interface FloatingSearchButtonProps {
  isOpen: boolean;
  onToggle: () => void;
  container: HTMLElement | null;
}

export const FloatingSearchButton = ({ isOpen, onToggle, container }: FloatingSearchButtonProps) => {
  const { isHidden } = useFloatingSearchVisibility();
  if (isHidden) return null;

  return createPortal(
    <SearchToggleButton isOpen={isOpen} onToggle={onToggle} className="search-floating-button" />,
    container ?? document.body,
  );
};
