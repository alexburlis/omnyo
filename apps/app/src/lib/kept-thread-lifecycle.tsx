import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

export interface KeptThreadLifecycle {
  registerCleanup: (cleanup: () => void) => () => void;
}

const KeptThreadLifecycleContext = createContext<KeptThreadLifecycle | null>(
  null,
);

export function useKeptThreadLifecycle(): KeptThreadLifecycle | null {
  return useContext(KeptThreadLifecycleContext);
}

export function KeptThreadLifecycleScope({
  children,
}: {
  children: ReactNode;
}) {
  const cleanupsRef = useRef(new Set<() => void>());

  const scope = useMemo<KeptThreadLifecycle>(
    () => ({
      registerCleanup: (cleanup) => {
        cleanupsRef.current.add(cleanup);

        return () => {
          cleanupsRef.current.delete(cleanup);
        };
      },
    }),
    [],
  );

  useEffect(
    () => () => {
      const cleanups = [...cleanupsRef.current];
      cleanupsRef.current.clear();

      for (const cleanup of cleanups) {
        cleanup();
      }
    },
    [],
  );

  return (
    <KeptThreadLifecycleContext.Provider value={scope}>
      {children}
    </KeptThreadLifecycleContext.Provider>
  );
}
