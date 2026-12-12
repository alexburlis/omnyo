import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom } from "jotai";
import { preloadThreadTerminal } from "./lazySecondaryPanelComponents";
import { backgroundTerminalsAtom } from "./background-terminals";
import { useQueryClient } from "@tanstack/react-query";
import {
  closeSecondaryPanelTabInState,
  createNewTabFixedPanelTab,
} from "@omnyo/client-core";
import type {
  TerminalCreateTarget,
  TerminalSession,
} from "@omnyo/server-contract";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import {
  DEFAULT_TERMINAL_COLS,
  DEFAULT_TERMINAL_ROWS,
} from "@/components/thread/terminal/useThreadTerminalController";
import { applyTerminalSessionUpsert } from "@/hooks/cache-owners/terminal-cache-owner";
import { useGuardedTerminalClose } from "@/components/thread/terminal/terminal-close-guard";
import { useCreateTerminal } from "@/hooks/queries/thread-terminal-queries";
import {
  useFixedPanelTabsState,
  useRemoveFixedRightTerminalTab,
  useSetFixedRightTerminalActiveTerminal,
  useUpdateFixedPanelTabsState,
} from "@/lib/fixed-panel-tabs";
import { isVisibleTerminalSession } from "@/lib/terminal-session-visibility";

interface UsePanelTerminalsArgs {
  sessions?: readonly TerminalSession[];
  panelStateId: string | null | undefined;
  syncThreadId: string | null | undefined;
  createTarget: TerminalCreateTarget | null;
  isFocused: boolean;
  acceptsSession: (session: TerminalSession) => boolean;
  tabsCarryTarget: boolean;
  reveal: () => void;
  onCloseLastTab?: () => void;
}

export interface PanelTerminals {
  autoFocusTerminalId: string | null;
  canStart: boolean;
  close: (terminalId: string) => void;
  end: (terminalId: string) => void;
  background: { id: string; title: string; resume: () => void }[];
  handleAutoFocusHandled: () => void;
  isStarting: boolean;
  open: (session: TerminalSession) => boolean;
  select: (terminalId: string, target?: TerminalCreateTarget) => void;
  start: () => void;
}

export function terminalTargetForSession(
  session: TerminalSession,
): TerminalCreateTarget {
  if (session.threadId !== null) {
    return { kind: "thread", threadId: session.threadId };
  }

  if (session.environmentId !== null) {
    return { kind: "environment", environmentId: session.environmentId };
  }

  return { kind: "host_path", hostId: session.hostId, cwd: session.initialCwd };
}

export function usePanelTerminals({
  sessions,
  panelStateId,
  syncThreadId,
  createTarget,
  isFocused,
  acceptsSession,
  tabsCarryTarget,
  reveal,
  onCloseLastTab,
}: UsePanelTerminalsArgs): PanelTerminals {
  const [autoFocusTerminalId, setAutoFocusTerminalId] = useState<string | null>(
    null,
  );

  const [hidden, setHidden] = useAtom(backgroundTerminalsAtom);
  const panel = useFixedPanelTabsState(panelStateId, syncThreadId);
  const queryClient = useQueryClient();
  const createTerminal = useCreateTerminal();
  const closeTerminal = useGuardedTerminalClose();

  const updatePanelState = useUpdateFixedPanelTabsState(
    panelStateId,
    syncThreadId,
  );

  const setActiveTerminal = useSetFixedRightTerminalActiveTerminal(
    panelStateId,
    syncThreadId,
  );

  const removeTerminalTab = useRemoveFixedRightTerminalTab(
    panelStateId,
    syncThreadId,
    onCloseLastTab,
  );

  const select = useCallback(
    (terminalId: string, target?: TerminalCreateTarget) => {
      setHidden((current) => {
        if (!current.has(terminalId)) return current;
        const next = new Map(current);
        next.delete(terminalId);

        return next;
      });
      setAutoFocusTerminalId(terminalId);
      setActiveTerminal(terminalId, target);
      reveal();
    },
    [reveal, setActiveTerminal, setHidden],
  );

  const open = useCallback(
    (session: TerminalSession) => {
      if (!isVisibleTerminalSession(session) || !acceptsSession(session)) {
        return false;
      }

      applyTerminalSessionUpsert({ queryClient, session });
      select(
        session.id,
        tabsCarryTarget ? terminalTargetForSession(session) : undefined,
      );

      return true;
    },
    [acceptsSession, queryClient, select, tabsCarryTarget],
  );

  const opening = useRef(false);
  const isStarting = createTerminal.isPending;
  const canStart = createTarget !== null;

  const start = useCallback(() => {
    if (createTarget === null || opening.current) return;
    opening.current = true;
    preloadThreadTerminal();
    void createTerminal
      .mutateAsync({
        cols: DEFAULT_TERMINAL_COLS,
        rows: DEFAULT_TERMINAL_ROWS,
        target: createTarget,
      })
      .then((session) => {
        updatePanelState((state) =>
          closeSecondaryPanelTabInState(state, createNewTabFixedPanelTab().id),
        );
        select(session.id, tabsCarryTarget ? createTarget : undefined);
      })
      .catch(() => undefined)
      .finally(() => {
        opening.current = false;
      });
  }, [createTarget, createTerminal, select, tabsCarryTarget, updatePanelState]);

  useAppCommandHandler("terminal.open", () => {
    if (!isFocused || !canStart) return false;
    start();

    return true;
  });

  const close = useCallback(
    (terminalId: string) => {
      const session = sessions?.find(
        (candidate) => candidate.id === terminalId,
      );

      const tab = panel.secondary.tabs.find(
        (candidate) =>
          candidate.kind === "terminal" && candidate.terminalId === terminalId,
      );

      const target =
        tab?.kind === "terminal" && tab.target
          ? tab.target
          : session
            ? terminalTargetForSession(session)
            : createTarget;

      if (
        panelStateId &&
        target &&
        (!session || isVisibleTerminalSession(session))
      ) {
        setHidden((current) =>
          new Map(current).set(terminalId, {
            panelId: panelStateId,
            target,
            title: session?.title ?? "Terminal",
          }),
        );
      }

      removeTerminalTab(terminalId);
    },
    [sessions, panel, panelStateId, createTarget, setHidden, removeTerminalTab],
  );

  useEffect(() => {
    if (!panelStateId || !sessions || hidden.size === 0) return;

    const stale = Array.from(hidden).filter(([id, entry]) => {
      if (entry.panelId !== panelStateId) return false;
      const session = sessions.find((candidate) => candidate.id === id);

      return session ? !isVisibleTerminalSession(session) : !tabsCarryTarget;
    });

    if (stale.length === 0) return;
    setHidden((current) => {
      const next = new Map(current);

      for (const [id, entry] of stale) {
        if (next.get(id) === entry) next.delete(id);
      }

      return next;
    });
  }, [hidden, panelStateId, sessions, setHidden, tabsCarryTarget]);

  const background = useMemo(
    () =>
      Array.from(hidden).flatMap(([id, entry]) => {
        if (entry.panelId !== panelStateId) return [];
        const session = sessions?.find((candidate) => candidate.id === id);

        if (
          !tabsCarryTarget &&
          (!session ||
            !acceptsSession(session) ||
            !isVisibleTerminalSession(session))
        )
          return [];

        return [
          {
            id,
            title: session?.title ?? entry.title,
            resume: () => {
              updatePanelState((state) =>
                closeSecondaryPanelTabInState(
                  state,
                  createNewTabFixedPanelTab().id,
                ),
              );
              select(id, tabsCarryTarget ? entry.target : undefined);
            },
          },
        ];
      }),
    [
      hidden,
      panelStateId,
      sessions,
      tabsCarryTarget,
      acceptsSession,
      select,
      updatePanelState,
    ],
  );

  const end = useCallback(
    (terminalId: string) => {
      let restoreTarget: TerminalCreateTarget | undefined;

      void closeTerminal(terminalId, {
        onBeforeClose: () => {
          updatePanelState((state) => {
            const tab = state.secondary.tabs.find(
              (entry) =>
                entry.kind === "terminal" && entry.terminalId === terminalId,
            );

            if (tab?.kind === "terminal") restoreTarget = tab.target;

            return state;
          });
          removeTerminalTab(terminalId);
        },
        onRollback: () => {
          select(terminalId, restoreTarget);
        },
      }).catch(() => undefined);
    },
    [closeTerminal, removeTerminalTab, select, updatePanelState],
  );

  const handleAutoFocusHandled = useCallback(
    () => setAutoFocusTerminalId(null),
    [],
  );

  return {
    autoFocusTerminalId,
    canStart,
    close,
    end,
    background,
    handleAutoFocusHandled,
    isStarting,
    open,
    select,
    start,
  };
}
