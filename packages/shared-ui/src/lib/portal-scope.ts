import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type Context,
} from "react";

export const PluginPortalRetentionContext = createContext<readonly string[]>(
  [],
);

const hiddenScopes = new Set<string>();

const visibilityListeners = new Set<() => void>();

export const pluginPortalVisibility = {
  subscribe(listener: () => void) {
    visibilityListeners.add(listener);

    return () => {
      visibilityListeners.delete(listener);
    };
  },
  isVisible(scopes: readonly string[]) {
    return !scopes.some((scope) => hiddenScopes.has(scope));
  },
  forget(scope: string) {
    hiddenScopes.delete(scope);
  },
  setVisible(scope: string, visible: boolean) {
    if (visible) hiddenScopes.delete(scope);
    else hiddenScopes.add(scope);

    for (const listener of visibilityListeners) listener();
  },
};

declare const __OMNYO_PLUGIN_ID__: string | undefined;

export const TransientOverlayContext = createContext<Set<() => void> | null>(
  null,
);

export function useDismissOnOwnerHide(open: boolean, dismiss: () => void) {
  const dismissals = useContext(TransientOverlayContext);
  useEffect(() => {
    if (!open || !dismissals) return;
    dismissals.add(dismiss);

    return () => {
      dismissals.delete(dismiss);
    };
  }, [dismiss, dismissals, open]);
}

export function useTransientOpenState({
  open,
  defaultOpen,
  onOpenChange,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const owner = useContext(TransientOverlayContext);
  const [internalOpen, setOpen] = useState(defaultOpen ?? false);

  const change = useCallback(
    (next: boolean) => {
      if (open === undefined) setOpen(next);
      onOpenChange?.(next);
    },
    [open, onOpenChange],
  );

  const current = open ?? internalOpen;
  useDismissOnOwnerHide(current, () => change(false));

  return owner ? { open: current, onOpenChange: change } : {};
}

export function usePortalRetentionProps(): {
  "data-omnyo-retention-scope"?: string;
  "data-omnyo-retention-hidden"?: "";
} {
  "use no memo";

  const host = globalThis as typeof globalThis & {
    __omnyoPluginRuntime?: {
      pluginPortalRetentionContext?: Context<readonly string[]>;
      pluginPortalVisibility?: typeof pluginPortalVisibility;
    };
  };

  const scopes = useContext(
    host.__omnyoPluginRuntime?.pluginPortalRetentionContext ??
      PluginPortalRetentionContext,
  );

  const retentionScope = scopes.length ? scopes.join(" ") : undefined;

  const visibility =
    host.__omnyoPluginRuntime?.pluginPortalVisibility ?? pluginPortalVisibility;

  const getVisible = () => visibility.isVisible(scopes);

  const visible = useSyncExternalStore(
    visibility.subscribe,
    getVisible,
    getVisible,
  );

  return {
    "data-omnyo-retention-scope": retentionScope,
    "data-omnyo-retention-hidden": visible ? undefined : "",
  };
}

export function usePortalScopeProps(ownerPluginId?: string) {
  const pluginId =
    ownerPluginId ??
    (typeof __OMNYO_PLUGIN_ID__ === "string" ? __OMNYO_PLUGIN_ID__ : undefined);

  return {
    ...usePortalRetentionProps(),
    "data-omnyo-portaled-overlay": "" as const,
    "data-omnyo-plugin-root": "" as const,
    ...(pluginId !== undefined ? { "data-omnyo-plugin": pluginId } : {}),
  };
}
