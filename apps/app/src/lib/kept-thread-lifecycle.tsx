import {
  Activity,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  TransientOverlayContext,
  PluginPortalRetentionContext,
  pluginPortalVisibility,
} from "@omnyo/shared-ui/lib/portal-scope";
import { setPortalScopeVisibility } from "./plugin-portal-retention";

export interface KeptThreadLifecycle {
  registerCleanup: (cleanup: () => void) => () => void;
  registerOnHide?: (onHide: () => (() => void) | void) => () => void;
}

const KeptThreadLifecycleContext = createContext<KeptThreadLifecycle | null>(
  null,
);

export function useKeptThreadLifecycle(): KeptThreadLifecycle | null {
  return useContext(KeptThreadLifecycleContext);
}

export function KeptThreadLifecycleScope({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const parents = useContext(PluginPortalRetentionContext);
  const scopes = useMemo(() => [...parents, id], [parents, id]);
  const [dismissals] = useState(() => new Set<() => void>());
  const cleanupsRef = useRef(new Set<() => void>());
  const hideHandlersRef = useRef(new Set<() => (() => void) | void>());
  const showCancelsRef = useRef(new Set<() => void>());

  const scope = useMemo<KeptThreadLifecycle>(
    () => ({
      registerCleanup: (cleanup) => {
        cleanupsRef.current.add(cleanup);

        return () => {
          cleanupsRef.current.delete(cleanup);
        };
      },
      registerOnHide: (onHide) => {
        hideHandlersRef.current.add(onHide);

        return () => {
          hideHandlersRef.current.delete(onHide);
        };
      },
    }),
    [],
  );

  // INVARIANT: Close transient controls before Activity disconnects their passive subscriptions.
  useLayoutEffect(() => {
    setPortalScopeVisibility(id, visible);

    if (visible) {
      const cancels = [...showCancelsRef.current];
      showCancelsRef.current.clear();

      for (const cancel of cancels) cancel();

      return;
    }

    for (const dismiss of dismissals) dismiss();

    for (const onHide of hideHandlersRef.current) {
      const cancel = onHide();

      if (typeof cancel === "function") showCancelsRef.current.add(cancel);
    }
  }, [dismissals, id, visible]);

  useEffect(() => () => pluginPortalVisibility.forget(id), [id]);

  useEffect(
    () => () => {
      const cancels = [...showCancelsRef.current];
      showCancelsRef.current.clear();

      for (const cancel of cancels) cancel();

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
      <TransientOverlayContext.Provider value={dismissals}>
        <PluginPortalRetentionContext.Provider value={scopes}>
          <Activity mode={visible ? "visible" : "hidden"}>{children}</Activity>
        </PluginPortalRetentionContext.Provider>
      </TransientOverlayContext.Provider>
    </KeptThreadLifecycleContext.Provider>
  );
}
