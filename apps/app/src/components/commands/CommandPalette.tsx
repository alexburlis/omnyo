import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { whenCriticalLoadsSettled } from "@/lib/split-load";
import { whenForegroundThreadIdle } from "@/lib/foreground-thread-priority";
import {
  Activity,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { recordTelemetryEvent } from "@/components/onboarding/onboarding-telemetry";
import { readClientUsageConsent } from "@/lib/usage-consent";
import { pluginCommandId, type KeyboardCommandId } from "@omnyo/domain";
import { Dialog, DialogContent, DialogTitle } from "@omnyo/shared-ui/dialog";
import {
  useAppCommandHandler,
  useIndexedAppCommandHandlers,
  useAppCommandRunner,
  useAppCommandShortcuts,
} from "./AppCommandProvider";
import type { PaletteAction } from "@/lib/command-palette/palette-action";
import {
  buildAppCommandActions,
  PALETTE_COMMAND_IDS,
  paletteActionIdForCommand,
} from "@/lib/command-palette/palette-app-commands";
import {
  readPaletteRecents,
  recordPaletteRecent,
} from "@/lib/command-palette/palette-recents";
import {
  buildPluginComposerCommandActions,
  buildPluginPaletteActions,
} from "@/lib/command-palette/palette-plugin-actions";
import { usePluginSlots } from "@/lib/plugin-slots";
import { getActiveThreadPanelOpener } from "@/components/plugin/plugin-thread-panel-navigation";
import { pluginListQueryOptions } from "@/hooks/queries/plugin-settings-queries";
import type { PluginSettingsCandidate } from "@/components/settings/plugin-settings-entries";
import { appQueryClient } from "@/lib/app-query-client";
import { useIsChatOnlyMember } from "@/lib/team";
import { LazyCommandPaletteBody } from "./LazyCommandPaletteBody";
import { ThreadSearchPaletteMode } from "./LazyThreadSearchPaletteMode";

const THREAD_SEARCH_ACTION_ID = paletteActionIdForCommand("thread.search");

function invocationTarget(invocation: {
  target: EventTarget | null;
}): EventTarget | null {
  return (
    invocation.target ??
    (typeof document === "undefined" ? null : document.activeElement)
  );
}

export interface CommandPaletteProps {
  threadId: string | null;
  projectId: string | null;
}

export function CommandPalette({ threadId, projectId }: CommandPaletteProps) {
  const isCompact = useIsCompactViewport();
  const isChatOnlyMember = useIsChatOnlyMember();
  const runner = useAppCommandRunner();
  const shortcuts = useAppCommandShortcuts(PALETTE_COMMAND_IDS);

  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open || !readClientUsageConsent().active) return;

    recordTelemetryEvent({
      name: "ui_feature_used",
      properties: { feature: "command_palette" },
    });
  }, [open]);

  const [query, setQuery] = useState("");
  const [actions, setActions] = useState<readonly PaletteAction[]>([]);
  const [searchingThreads, setSearchingThreads] = useState(false);

  const [installedPlugins, setInstalledPlugins] = useState<
    readonly PluginSettingsCandidate[]
  >([]);

  const [recents, setRecents] = useState<readonly string[]>(() =>
    readPaletteRecents(),
  );

  useEffect(() => {
    if (
      LazyCommandPaletteBody.isLoaded() &&
      ThreadSearchPaletteMode.isLoaded()
    ) {
      return;
    }

    let cancelled = false;

    void whenCriticalLoadsSettled()
      .then(() => whenForegroundThreadIdle())
      .then(() => {
        if (cancelled) return;

        if (!LazyCommandPaletteBody.isLoaded()) {
          void LazyCommandPaletteBody.preloadWhenIdle();
        }

        if (!ThreadSearchPaletteMode.isLoaded()) {
          void ThreadSearchPaletteMode.preloadWhenIdle();
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const pluginSlots = usePluginSlots();

  const pluginCommandIds = useMemo(
    () =>
      pluginSlots.commandPaletteActions.map((command) =>
        pluginCommandId(command.pluginId, command.id),
      ),
    [pluginSlots.commandPaletteActions],
  );

  const pluginShortcuts = useAppCommandShortcuts(pluginCommandIds);

  const appPluginCommands = useMemo(
    () =>
      pluginSlots.commandPaletteActions.filter(
        (command) => command.target === "app",
      ),
    [pluginSlots.commandPaletteActions],
  );

  const composerPluginCommands = useMemo(
    () =>
      pluginSlots.commandPaletteActions.filter(
        (command) => command.target === "composer",
      ),
    [pluginSlots.commandPaletteActions],
  );

  const appPluginCommandIds = useMemo(
    () =>
      appPluginCommands.map((command) =>
        pluginCommandId(command.pluginId, command.id),
      ),
    [appPluginCommands],
  );

  useIndexedAppCommandHandlers(appPluginCommandIds, (index) => {
    const slot = appPluginCommands[index];

    if (!slot) return false;

    const action = buildPluginPaletteActions({
      slots: [slot],
      threadId,
      projectId,
      openThreadPanel: getActiveThreadPanelOpener(),
    })[0];

    if (!action) return false;
    action.run();

    return true;
  });
  const openTargetRef = useRef<EventTarget | null>(null);
  const actionMovedFocusRef = useRef(false);
  const ranActionRef = useRef(false);

  const buildActions = useCallback(
    (target: EventTarget | null) => {
      const availability = runner.buildAvailabilitySnapshot(target);

      const isAvailable = (command: KeyboardCommandId) =>
        availability.isAvailable(command);

      return [
        ...buildAppCommandActions({
          target,
          isCommandAvailable: isAvailable,
          dispatch: runner.dispatch,
          shortcuts,
        }).filter(
          (action) => !isChatOnlyMember || !action.id.startsWith("app:thread."),
        ),
        ...[
          ...buildPluginPaletteActions({
            slots: appPluginCommands,
            threadId,
            projectId,
            openThreadPanel: getActiveThreadPanelOpener(),
          }),
          ...buildPluginComposerCommandActions({
            slots: composerPluginCommands,
            target,
            isCommandAvailable: isAvailable,
            dispatch: runner.dispatch,
          }),
        ].map((action) => {
          const parsedShortcut = pluginShortcuts.get(
            action.id as Parameters<typeof pluginShortcuts.get>[0],
          );

          return {
            ...action,
            shortcut: parsedShortcut ?? null,
          };
        }),
      ];
    },
    [
      appPluginCommands,
      composerPluginCommands,
      isChatOnlyMember,
      projectId,
      pluginShortcuts,
      runner,
      shortcuts,
      threadId,
    ],
  );

  const prepareOpen = useCallback(
    (target: EventTarget | null) => {
      if (!open) openTargetRef.current = target;
      setActions(buildActions(openTargetRef.current));
      setQuery("");
      void appQueryClient
        .fetchQuery(pluginListQueryOptions({ enabled: true }))
        .then(setInstalledPlugins, () => {});
    },
    [buildActions, open],
  );

  useAppCommandHandler("palette.open", (invocation) => {
    const target = invocationTarget(invocation);
    prepareOpen(target);
    setSearchingThreads(false);
    setOpen(true);

    return true;
  });

  useAppCommandHandler(
    "thread.search",
    (invocation) => {
      if (isChatOnlyMember) return false;
      const target = invocationTarget(invocation);
      prepareOpen(target);
      setSearchingThreads(true);
      setOpen(true);

      return true;
    },
    100,
  );

  const shortcutActions = useMemo(() => {
    const byId = new Map(actions.map((action) => [action.id, action]));
    const byCommand = new Map<KeyboardCommandId, PaletteAction>();

    for (const command of PALETTE_COMMAND_IDS) {
      const action = byId.get(paletteActionIdForCommand(command));

      if (action) byCommand.set(command, action);
    }

    for (const command of pluginCommandIds) {
      const action = byId.get(command);

      if (action) byCommand.set(command, action);
    }

    return byCommand;
  }, [actions, pluginCommandIds]);

  const closeAndRun = useCallback((run: () => void) => {
    ranActionRef.current = true;
    setOpen(false);
    run();
  }, []);

  const chooseAction = useCallback(
    (action: PaletteAction) => {
      setRecents((current) => recordPaletteRecent(current, action.id));

      if (action.id === THREAD_SEARCH_ACTION_ID) {
        action.run();

        return;
      }

      closeAndRun(action.run);
    },
    [closeAndRun],
  );

  const handleCloseAutoFocus = useCallback((event: Event) => {
    const active = document.activeElement;

    const moved =
      ranActionRef.current &&
      active instanceof HTMLElement &&
      active !== document.body &&
      !(event.target instanceof Node && event.target.contains(active));

    actionMovedFocusRef.current = moved;

    if (moved) event.preventDefault();
  }, []);

  const handleAfterCloseAutoFocus = useCallback(() => {
    const target = openTargetRef.current;
    const movedFocus = actionMovedFocusRef.current;
    actionMovedFocusRef.current = false;
    ranActionRef.current = false;

    if (!movedFocus && target instanceof HTMLElement && target.isConnected) {
      target.focus({ preventScroll: true });
    }
  }, []);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);

    if (!nextOpen) {
      setSearchingThreads(false);
      setQuery("");
    }
  }, []);

  const exitMode = () => {
    setSearchingThreads(false);
    setQuery("");
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        hideCloseButton
        aria-describedby={undefined}
        compactContentClassName="h-[min(32rem,80dvh)]"
        overlayClassName="omnyo-spotlight-backdrop"
        className={`omnyo-spotlight top-[12%] max-w-[640px] translate-y-0 gap-0 p-0 ${isCompact ? "min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)]" : ""}`}
        onCloseAutoFocus={handleCloseAutoFocus}
        onAfterCloseAutoFocus={handleAfterCloseAutoFocus}
        onKeyDownCapture={(event) => {
          if (
            !open ||
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          ) {
            return;
          }

          const command = runner.getShortcutCommand(event.nativeEvent, [
            "palette.open",
            ...shortcutActions.keys(),
          ]);

          if (command === null) return;
          event.preventDefault();
          event.stopPropagation();

          if (command === "palette.open") {
            runner.dispatch(command, openTargetRef.current);

            return;
          }

          const action = shortcutActions.get(command);

          if (action) chooseAction(action);
        }}
        onEscapeKeyDown={(event) => {
          if (searchingThreads) {
            event.preventDefault();
            exitMode();
          }
        }}
        data-testid="command-palette"
      >
        <DialogTitle className="sr-only">Quick palette</DialogTitle>
        <Activity mode={open && !searchingThreads ? "visible" : "hidden"}>
          <LazyCommandPaletteBody
            actions={actions}
            installedPlugins={installedPlugins}
            recents={recents}
            query={query}
            onQueryChange={setQuery}
            onChoose={chooseAction}
          />
        </Activity>
        {searchingThreads ? (
          <ThreadSearchPaletteMode
            query={query}
            onQueryChange={setQuery}
            onExit={exitMode}
            onChoose={closeAndRun}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
