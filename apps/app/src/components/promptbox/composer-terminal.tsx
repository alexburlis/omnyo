import { useCallback, useMemo } from "react";
import { atom, useAtom, useStore } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type {
  TerminalCreateTarget,
  TerminalSession,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { AppCommandShortcutPill } from "@/components/commands/AppCommandShortcutHint";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import {
  TerminalFrame,
  helpDismissedAtom,
} from "@/components/thread/terminal/TerminalFrame";
import { appCommandTarget } from "@/lib/app-command-targets";
import {
  LazyThreadTerminalPanel,
  preloadThreadTerminal,
} from "@/components/secondary-panel/lazySecondaryPanelComponents";
import { useGuardedTerminalClose } from "@/components/thread/terminal/terminal-close-guard";
import {
  DEFAULT_TERMINAL_COLS,
  DEFAULT_TERMINAL_ROWS,
} from "@/components/thread/terminal/useThreadTerminalController";
import {
  useCreateTerminal,
  useSendTerminalInput,
  useThreadTerminals,
} from "@/hooks/queries/thread-terminal-queries";
import { appToast } from "@/components/ui/app-toast";
import { isVisibleTerminalSession } from "@/lib/terminal-session-visibility";
import { COMPOSER_TOOL_BUTTON_CLASS } from "./composer-tool-button";
import { modifierSubmitShortcutLabel } from "./modifier-submit-shortcut";

/** Typed first into an empty composer, this switches it to terminal mode. */
export const COMPOSER_SHELL_TRIGGER = "!";

export const COMPOSER_SHELL_PLACEHOLDER = "Type a command";

export function shellCommandInput(command: string): string {
  return `${command.replace(/\r?\n/gu, "\r")}\r`;
}

const startingTerminalsAtom = atom(
  new Map<string, { hostId: string | undefined; operation: Promise<string> }>(),
);

const composerTerminalIdsAtom = atomWithStorage<Record<string, string>>(
  "omnyo.composerTerminals",
  {},
  undefined,
  { getOnInit: true },
);

const composerTerminalShownAtom = atom<Record<string, boolean>>({});

const composerShellModeAtom = atom<Record<string, boolean>>({});

export interface ComposerTerminal {
  isShown: boolean;
  isStarting: boolean;
  session: TerminalSession | null;
  shellMode: boolean;
  target: TerminalCreateTarget;
  close: () => void;
  hide: () => void;
  run: (command: string) => Promise<void>;
  setShellMode: (active: boolean) => void;
  toggle: () => void;
}

export function useComposerTerminal(
  threadId: string | null,
  hostId?: string,
): ComposerTerminal | null {
  const store = useStore();
  const [starting, setStarting] = useAtom(startingTerminalsAtom);
  const [terminalIds, setTerminalIds] = useAtom(composerTerminalIdsAtom);
  const [shown, setShown] = useAtom(composerTerminalShownAtom);
  const [shellModes, setShellModes] = useAtom(composerShellModeAtom);
  const terminalId = threadId === null ? null : (terminalIds[threadId] ?? null);

  const wantsShown = threadId !== null && shown[threadId] === true;
  const shellMode = threadId !== null && shellModes[threadId] === true;

  const setShellMode = useCallback(
    (active: boolean) => {
      if (active) preloadThreadTerminal();
      setShellModes((current) => {
        if (threadId === null || (current[threadId] === true) === active) {
          return current;
        }

        if (active) return { ...current, [threadId]: true };
        const { [threadId]: _removed, ...rest } = current;

        return rest;
      });
    },
    [setShellModes, threadId],
  );

  const target = useMemo<TerminalCreateTarget | null>(
    () => (threadId === null ? null : { kind: "thread", threadId }),
    [threadId],
  );

  const terminals = useThreadTerminals(threadId ?? "", {
    enabled: terminalId !== null,
  });

  const createTerminal = useCreateTerminal();
  const sendInput = useSendTerminalInput();
  const guardedClose = useGuardedTerminalClose();

  const matchingSession = useCallback(
    (sessions: TerminalSession[] | undefined, id: string | null) =>
      id === null
        ? null
        : (sessions?.find(
            (candidate) =>
              candidate.id === id &&
              candidate.threadId === threadId &&
              (!hostId || candidate.hostId === hostId) &&
              isVisibleTerminalSession(candidate),
          ) ?? null),
    [threadId, hostId],
  );

  const session = matchingSession(terminals.data?.sessions, terminalId);
  const isStarting = threadId !== null && starting.has(threadId);
  const isShown = wantsShown && (session !== null || isStarting);

  const setThreadShown = useCallback(
    (value: boolean) =>
      setShown((current) => {
        if (threadId === null || (current[threadId] === true) === value)
          return current;

        if (value) return { ...current, [threadId]: true };
        const { [threadId]: _removed, ...rest } = current;

        return rest;
      }),
    [setShown, threadId],
  );

  const setThreadTerminalId = useCallback(
    (id: string | null) =>
      setTerminalIds((current) => {
        if (threadId === null) return current;

        if (id === null) {
          if (!(threadId in current)) return current;
          const { [threadId]: _removed, ...rest } = current;

          return rest;
        }

        return { ...current, [threadId]: id };
      }),
    [setTerminalIds, threadId],
  );

  const ensureSession = useCallback((): Promise<string> => {
    if (target?.kind !== "thread")
      return Promise.reject(new Error("Composer terminal needs a chat"));
    const key = target.threadId;
    const pending = store.get(startingTerminalsAtom).get(key);

    if (pending) {
      if (pending.hostId !== hostId)
        return Promise.reject(
          new Error(
            "The chat’s machine changed while the terminal was starting.",
          ),
        );

      return pending.operation;
    }

    if (session?.status === "running") return Promise.resolve(session.id);

    preloadThreadTerminal();

    const open = async () => {
      const savedId = store.get(composerTerminalIdsAtom)[key];

      if (savedId) {
        const inventory = await terminals.refetch({
          cancelRefetch: false,
          throwOnError: true,
        });

        const restored = matchingSession(inventory.data?.sessions, savedId);

        if (restored) {
          if (restored.status !== "running")
            throw new Error("The terminal is reconnecting.");

          return restored.id;
        }
      }

      const created = await createTerminal.mutateAsync({
        cols: DEFAULT_TERMINAL_COLS,
        rows: DEFAULT_TERMINAL_ROWS,
        start: { mode: "shell" },
        target,
        title: "Chat terminal",
      });

      if (created.threadId !== key || (hostId && created.hostId !== hostId))
        throw new Error("The terminal belongs to a different chat or machine.");

      if (created.status !== "running")
        throw new Error("The shell exited during startup.");
      setThreadTerminalId(created.id);

      return created.id;
    };

    const operation = open()
      .catch((error: unknown) => {
        setThreadShown(false);

        if (error instanceof Error) appToast.error(error.message);
        throw error;
      })
      .finally(() => {
        setStarting((current) => {
          const next = new Map(current);
          next.delete(key);

          return next;
        });
      });

    setStarting((current) => new Map(current).set(key, { hostId, operation }));

    return operation;
  }, [
    store,
    createTerminal,
    session,
    setThreadTerminalId,
    setThreadShown,
    setStarting,
    target,
    hostId,
    matchingSession,
    terminals,
  ]);

  const run = useCallback(
    async (command: string) => {
      setThreadShown(true);
      const id = await ensureSession();
      await sendInput.mutateAsync({
        terminalId: id,
        text: shellCommandInput(command),
      });
    },
    [ensureSession, sendInput, setThreadShown],
  );

  const hide = useCallback(() => {
    if (session) store.set(helpDismissedAtom, true);
    setThreadShown(false);
  }, [setThreadShown, store, session]);

  const toggle = useCallback(() => {
    if (isShown) {
      hide();

      return;
    }

    setThreadShown(true);
    void ensureSession().catch(() => setThreadShown(false));
  }, [ensureSession, isShown, setThreadShown, hide]);

  const close = useCallback(() => {
    if (session === null) return;

    const closingId = session.id;

    void guardedClose(closingId, {
      onBeforeClose: () => {
        if (store.get(composerTerminalIdsAtom)[threadId ?? ""] !== closingId)
          return;
        setThreadShown(false);
        setThreadTerminalId(null);
      },
      onRollback: () => {
        if (
          store.get(composerTerminalIdsAtom)[threadId ?? ""] ||
          store.get(startingTerminalsAtom).has(threadId ?? "")
        )
          return;
        setThreadShown(true);
        setThreadTerminalId(closingId);
      },
    }).catch(() => undefined);
  }, [
    guardedClose,
    session,
    setThreadShown,
    setThreadTerminalId,
    store,
    threadId,
  ]);

  if (target === null) return null;

  return {
    close,
    hide,
    isShown,
    isStarting,
    run,
    session,
    setShellMode,
    shellMode,
    target,
    toggle,
  };
}

const SHORTCUT_PILL_CLASS = "bg-transparent px-1 py-0.5 opacity-70";

export function ComposerShellModeHeader() {
  return (
    <div
      data-composer-shell-mode=""
      className="flex min-h-7 items-center gap-1.5 text-xs text-subtle-foreground"
    >
      <Icon name="Terminal" className="size-3.5 shrink-0" aria-hidden />
      <span>Runs in terminal</span>
      <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground">
        <AppCommandShortcutPill
          shortcut={{ label: modifierSubmitShortcutLabel() }}
          className={SHORTCUT_PILL_CLASS}
        />
        sends as message
      </span>
    </div>
  );
}

export function ComposerTerminalToggleButton({
  className,
  onToggle,
}: {
  className?: string;
  onToggle: () => void;
}) {
  const shortcut = useAppCommandShortcut("composer.terminal.toggle");

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Show terminal"
          data-composer-terminal-toggle=""
          {...appCommandTarget("composer.terminal.toggle")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggle}
          className={cn(COMPOSER_TOOL_BUTTON_CLASS, "relative", className)}
        >
          <Icon name="Terminal" className="size-4" />
          <span
            aria-hidden
            className="absolute top-1 right-1 size-1.5 rounded-full bg-success"
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" className="flex items-center gap-2">
        Show terminal
        {shortcut ? <AppCommandShortcutPill shortcut={shortcut} /> : null}
      </TooltipContent>
    </Tooltip>
  );
}

export function ComposerTerminalCard({
  terminal,
  onSelectionAddToChat,
  onShowChat,
}: {
  terminal: ComposerTerminal;
  onSelectionAddToChat: (text: string) => void;
  onShowChat: () => void;
}) {
  const session = terminal.session;

  return (
    <TerminalFrame
      session={session}
      onEnd={terminal.close}
      onShowChat={onShowChat}
    >
      <div className="px-1.5 pb-1.5">
        <div className="h-[min(42vh,360px)] overflow-hidden rounded-[10px] bg-sidebar">
          {session ? (
            <LazyThreadTerminalPanel
              autoFocus
              isPanelOpen
              isPanelPersistedOpen
              onSelectionAddToChat={onSelectionAddToChat}
              target={terminal.target}
              terminalId={session.id}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
              Starting terminal…
            </div>
          )}
        </div>
      </div>
    </TerminalFrame>
  );
}
