import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

interface FloatingSearchContextValue {
  isHidden: boolean;
  hide: () => () => void;
}

const FloatingSearchContext = createContext<FloatingSearchContextValue | null>(null);

export const FloatingSearchProvider = ({ children }: { children: ReactNode }) => {
  const [hiddenViews, setHiddenViews] = useState<ReadonlySet<symbol>>(() => new Set());
  const hide = useCallback(() => {
    const view = Symbol();
    setHiddenViews((current) => new Set([...current, view]));
    return () => {
      setHiddenViews((current) => {
        const remaining = new Set(current);
        remaining.delete(view);
        return remaining;
      });
    };
  }, []);

  return (
    <FloatingSearchContext.Provider value={{ isHidden: hiddenViews.size > 0, hide }}>
      {children}
    </FloatingSearchContext.Provider>
  );
};

// Keep the hooks beside their provider, as with the existing app contexts.
// eslint-disable-next-line react-refresh/only-export-components
export const useFloatingSearchVisibility = (): FloatingSearchContextValue => {
  const context = useContext(FloatingSearchContext);
  if (!context) throw new Error('useFloatingSearchVisibility must be used within a FloatingSearchProvider.');
  return context;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useHideFloatingSearch = (shouldHide: boolean): void => {
  const { hide } = useFloatingSearchVisibility();
  useEffect(() => {
    if (shouldHide) return hide();
  }, [shouldHide, hide]);
};
