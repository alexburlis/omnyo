import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusDot } from "@omnyo/shared-ui/status-dot";

type Presentation = "row" | "chat" | "reply";

interface MobileNeedsYouState {
  key: string;
  presentation: Presentation;
}

const MobileNeedsYouContext = createContext<{
  state: MobileNeedsYouState | null;
  setState: Dispatch<SetStateAction<MobileNeedsYouState | null>>;
  rowMounted: boolean;
  setRowMounted: Dispatch<SetStateAction<boolean>>;
  registerReopen: (handler: (() => void) | null) => () => void;
  invokeReopen: () => boolean;
} | null>(null);

export function MobileNeedsYouProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<MobileNeedsYouState | null>(null);
  const [rowMounted, setRowMounted] = useState(false);
  const reopenRef = useRef<(() => void) | null>(null);

  const registerReopen = useCallback((handler: (() => void) | null) => {
    reopenRef.current = handler;

    return () => {
      if (reopenRef.current === handler) {
        reopenRef.current = null;
      }
    };
  }, []);

  const invokeReopen = useCallback(() => {
    const handler = reopenRef.current;

    if (!handler) return false;
    handler();

    return true;
  }, []);

  const value = useMemo(
    () => ({
      state,
      setState,
      rowMounted,
      setRowMounted,
      registerReopen,
      invokeReopen,
    }),
    [invokeReopen, registerReopen, rowMounted, state],
  );

  return (
    <MobileNeedsYouContext.Provider value={value}>
      {children}
    </MobileNeedsYouContext.Provider>
  );
}

export function useMobileNeedsYouPresentation(
  threadId: string,
  key: string | null,
  onReopen?: () => void,
) {
  const owner = useContext(MobileNeedsYouContext);

  const [localState, setLocalState] = useState<MobileNeedsYouState | null>(
    null,
  );

  const state = owner?.state ?? localState;
  const setState = owner?.setState ?? setLocalState;
  const requestKey = key === null ? null : `${threadId}:${key}`;
  const registerReopen = owner?.registerReopen;

  useLayoutEffect(() => {
    setState((current) =>
      requestKey === null
        ? null
        : current?.key === requestKey
          ? current
          : { key: requestKey, presentation: "row" },
    );
  }, [requestKey, setState]);

  useLayoutEffect(() => {
    if (!registerReopen) return;

    return registerReopen(onReopen ?? null);
  }, [onReopen, registerReopen]);

  const present = (presentation: Presentation) =>
    setState((current) =>
      current?.key === requestKey ? { ...current, presentation } : current,
    );

  return {
    presentation: state?.key === requestKey ? state.presentation : "row",
    dismiss: () => present("chat"),
    reply: () => present("reply"),
  };
}

function isMobileNeedsYouHeaderButtonVisible(
  owner: {
    state: MobileNeedsYouState | null;
    rowMounted: boolean;
  } | null,
  threadId: string | null,
): boolean {
  const state = owner?.state;

  return Boolean(
    threadId &&
    state &&
    state.key.startsWith(`${threadId}:`) &&
    (state.presentation === "chat" || !owner?.rowMounted),
  );
}

export function useMobileNeedsYouHeaderButtonVisible(
  threadId: string | null,
): boolean {
  return isMobileNeedsYouHeaderButtonVisible(
    useContext(MobileNeedsYouContext),
    threadId,
  );
}

export function useMobileNeedsYouReopen(
  threadId: string | null,
): (() => void) | null {
  const owner = useContext(MobileNeedsYouContext);
  const state = owner?.state;

  if (
    !owner ||
    !state ||
    !isMobileNeedsYouHeaderButtonVisible(owner, threadId)
  ) {
    return null;
  }

  return () => {
    if (owner.invokeReopen()) return;
    owner.setState({ ...state, presentation: "reply" });
  };
}

export function MobileNeedsYouHeaderButton({ threadId }: { threadId: string }) {
  const reopen = useMobileNeedsYouReopen(threadId);

  if (reopen === null) return null;

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="shrink-0 text-attention-text"
      aria-label="Needs you: reopen pending request"
      onClick={reopen}
    >
      Needs you
    </Button>
  );
}

export function MobileNeedsYouRow({
  text,
  onReply,
  onDismiss,
}: {
  text: string;
  onReply: () => void;
  onDismiss: () => void;
}) {
  const setRowMounted = useContext(MobileNeedsYouContext)?.setRowMounted;
  useLayoutEffect(() => {
    setRowMounted?.(true);

    return () => setRowMounted?.(false);
  }, [setRowMounted]);

  return (
    <div
      data-mobile-needs-you-row=""
      className="flex min-w-0 items-center gap-2 px-3 py-1"
    >
      <StatusDot tone="warning" />
      <span className="min-w-0 flex-1 truncate text-sm" title={text}>
        <span className="font-medium">Needs you</span>
        {" · "}
        {text}
      </span>
      <Button type="button" variant="soft" size="sm" onClick={onReply}>
        Reply
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Dismiss request and return to chat"
        onClick={onDismiss}
      >
        <Icon name="X" aria-hidden />
      </Button>
    </div>
  );
}
