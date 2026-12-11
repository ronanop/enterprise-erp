"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

type PageChromeTitleContextValue = {
  title: string | null;
  setTitle: (title: string | null) => void;
};

const PageChromeTitleContext = createContext<PageChromeTitleContextValue | null>(null);

export function PageChromeTitleProvider({ children }: { children: ReactNode }) {
  const [title, setTitle] = useState<string | null>(null);
  const value = useMemo(() => ({ title, setTitle }), [title]);
  return (
    <PageChromeTitleContext.Provider value={value}>{children}</PageChromeTitleContext.Provider>
  );
}

export function usePageChromeTitleValue(): string | null {
  return useContext(PageChromeTitleContext)?.title ?? null;
}

/** Sets the topbar page title while mounted; clears on unmount. */
export function usePageChromeTitle(title: string | null) {
  const ctx = useContext(PageChromeTitleContext);
  useEffect(() => {
    if (!ctx) return;
    ctx.setTitle(title);
    return () => ctx.setTitle(null);
  }, [ctx, title]);
}
