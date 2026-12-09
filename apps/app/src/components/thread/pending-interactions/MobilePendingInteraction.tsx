import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

interface MobilePendingInteractionOwner {
  activeId: string | null;
  register: (id: string, expandedByDefault: boolean) => () => void;
  open: (id: string) => void;
  minimize: (id: string) => void;
  onDismiss?: () => void;
  hideTrigger: boolean;
}

const MobilePendingInteractionContext =
  createContext<MobilePendingInteractionOwner | null>(null);

export function MobilePendingInteractionProvider({
  children,
  onDismiss,
  hideTrigger = false,
}: {
  children: ReactNode;
  onDismiss?: () => void;
  hideTrigger?: boolean;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);

  const minimize = useCallback((id: string) => {
    setActiveId((current) => (current === id ? null : current));
  }, []);

  const register = useCallback(
    (id: string, expandedByDefault: boolean) => {
      if (expandedByDefault) setActiveId((current) => current ?? id);

      return () => minimize(id);
    },
    [minimize],
  );

  const open = useCallback((id: string) => setActiveId(id), []);

  const owner = useMemo(
    () => ({ activeId, register, open, minimize, onDismiss, hideTrigger }),
    [activeId, register, open, minimize, onDismiss, hideTrigger],
  );

  return (
    <MobilePendingInteractionContext.Provider value={owner}>
      {children}
    </MobilePendingInteractionContext.Provider>
  );
}

export function useMobilePendingInteraction({
  enabled,
  expandedByDefault,
  interactionKey,
}: {
  enabled: boolean;
  expandedByDefault: boolean;
  interactionKey?: string;
}) {
  const owner = useContext(MobilePendingInteractionContext);
  const shellId = useId();

  const id =
    interactionKey === undefined ? shellId : `${shellId}:${interactionKey}`;

  const [localOpen, setLocalOpen] = useState(expandedByDefault);
  const register = owner?.register;
  const open = owner?.open;
  const minimize = owner?.minimize;
  const onDismiss = owner?.onDismiss;

  useLayoutEffect(() => {
    if (!enabled) return;

    if (register) return register(id, expandedByDefault);

    if (expandedByDefault) setLocalOpen(true);
  }, [enabled, expandedByDefault, id, register]);

  const setOpen = useCallback(
    (next: boolean) => {
      if (open && minimize) {
        if (next) open(id);
        else {
          minimize(id);
          onDismiss?.();
        }
      } else setLocalOpen(next);
    },
    [id, minimize, open, onDismiss],
  );

  return {
    isOpen: owner ? owner.activeId === id : localOpen,
    setOpen,
    hideTrigger: owner?.hideTrigger ?? false,
  };
}
