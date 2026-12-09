import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";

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
} | null>(null);

export function MobileNeedsYouProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<MobileNeedsYouState | null>(null);
  const [rowMounted, setRowMounted] = useState(false);

  const value = useMemo(
    () => ({ state, setState, rowMounted, setRowMounted }),
    [state, rowMounted],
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
) {
  const owner = useContext(MobileNeedsYouContext);

  const [localState, setLocalState] = useState<MobileNeedsYouState | null>(
    null,
  );

  const state = owner?.state ?? localState;
  const setState = owner?.setState ?? setLocalState;
  const requestKey = key === null ? null : `${threadId}:${key}`;

  useLayoutEffect(() => {
    setState((current) =>
      requestKey === null
        ? null
        : current?.key === requestKey
          ? current
          : { key: requestKey, presentation: "row" },
    );
  }, [requestKey, setState]);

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

export function MobileNeedsYouHeaderButton({ threadId }: { threadId: string }) {
  const owner = useContext(MobileNeedsYouContext);
  const state = owner?.state;

  if (
    !state ||
    !state.key.startsWith(`${threadId}:`) ||
    (state.presentation !== "chat" && owner?.rowMounted)
  )
    return null;

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="shrink-0 text-attention"
      aria-label="Reopen pending request"
      onClick={() => owner?.setState({ ...state, presentation: "reply" })}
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
      className="flex min-w-0 items-center gap-2 px-3 py-2"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-attention" />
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
