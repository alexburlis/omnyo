import { useState, type ReactNode } from "react";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type { TerminalSession } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@omnyo/shared-ui/tooltip";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutPill } from "@/components/commands/AppCommandShortcutHint";
import { useComposerShortcutCapture } from "@/components/commands/composer-shortcut-capture";
import { appCommandTarget } from "@/lib/app-command-targets";
import { browserPlatform, formatAppShortcut } from "@/lib/app-keybindings";
import { useTerminalClosePending } from "./terminal-close-guard";

export const helpDismissedAtom = atomWithStorage(
  "omnyo.terminalHintsDismissed",
  false,
  undefined,
  { getOnInit: true },
);

const panelToggleCommands = ["panel.toggle"] as const;

const terminalToggleCommands = ["composer.terminal.toggle"] as const;

function controlShortcut(key: string, shift = false) {
  return formatAppShortcut(
    { alt: false, control: true, meta: false, mod: false, shift, key },
    browserPlatform(),
  );
}

export function TerminalFrame({
  children,
  session,
  onEnd,
  onShowChat,
}: {
  children: ReactNode;
  session: TerminalSession | null;
  onEnd: () => void;
  onShowChat?: () => void;
}) {
  const composer = onShowChat !== undefined;
  const ending = useTerminalClosePending(session?.id);

  const shortcut = useAppCommandShortcut(
    composer ? "composer.terminal.toggle" : "panel.toggle",
  );

  const [dismissed, setDismissed] = useAtom(helpDismissedAtom);
  const [helpOpen, setHelpOpen] = useState(false);
  const showingHelp = helpOpen || !dismissed;

  const captureToggle = useComposerShortcutCapture(
    composer ? terminalToggleCommands : panelToggleCommands,
  );

  const endShortcut = controlShortcut("Backspace", true);

  const toggleHelp = () => {
    setDismissed(true);
    setHelpOpen(!showingHelp);
  };

  return (
    <div
      data-composer-terminal={composer ? "" : undefined}
      onKeyDownCapture={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        )
          return;

        if (
          event.ctrlKey &&
          event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          event.key === "Backspace"
        ) {
          event.preventDefault();
          event.stopPropagation();

          if (!event.repeat && session && !ending) onEnd();

          return;
        }

        if (!event.repeat) captureToggle(event);
      }}
      className={
        composer
          ? "group/composer-terminal relative w-full overflow-hidden rounded-2xl bg-(--material-raised) shadow-(--material-shadow-raised)"
          : "flex h-full min-h-0 flex-col"
      }
    >
      <div className="flex h-9 shrink-0 items-center gap-1.5 pr-1.5 pl-3.5 text-xs text-subtle-foreground">
        <Icon name="Terminal" className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 truncate font-mono">
          {session
            ? composer || session.title.startsWith("Native session · ")
              ? session.title
              : session.initialCwd
            : "Starting terminal…"}
        </span>
        {session ? (
          <span
            role="status"
            aria-label={
              session.status === "running" ? "Running" : "Disconnected"
            }
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              session.status === "running" ? "bg-success" : "bg-warning",
            )}
          />
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={toggleHelp}
                aria-label="Terminal shortcuts"
                aria-expanded={showingHelp}
                className="size-7 rounded-full text-subtle-foreground hover:text-foreground"
              >
                <Icon name="Keyboard" className="size-3.5" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Terminal shortcuts</TooltipContent>
          </Tooltip>
          {composer ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onShowChat}
              aria-label="Back to chat"
              {...appCommandTarget("composer.terminal.toggle")}
              className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-subtle-foreground hover:text-foreground"
            >
              <Icon name="MessageSquare" className="size-3.5" aria-hidden />
              Chat
              {shortcut ? (
                <AppCommandShortcutPill
                  shortcut={shortcut}
                  className="bg-transparent px-1 py-0.5 opacity-70"
                />
              ) : null}
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={onEnd}
                disabled={session === null || ending}
                aria-busy={ending}
                aria-keyshortcuts="Control+Shift+Backspace"
                aria-label="End terminal session"
                className="size-7 rounded-full text-subtle-foreground hover:text-destructive-text"
              >
                <Icon
                  name={ending ? "Spinner" : "Trash2"}
                  className={cn("size-3.5", ending && "animate-spin")}
                  aria-hidden
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>End session · {endShortcut}</TooltipContent>
          </Tooltip>
          {composer ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={onShowChat}
                  aria-label="Hide terminal"
                  className="size-7 rounded-full text-subtle-foreground hover:text-foreground"
                >
                  <Icon name="X" className="size-3.5" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Hide and keep running</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>
      {showingHelp ? (
        <div
          role="group"
          aria-label="Terminal tips"
          className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3.5 pb-2 text-xs text-subtle-foreground"
        >
          <span className="flex items-center gap-1.5">
            {shortcut ? (
              <AppCommandShortcutPill ariaHidden={false} shortcut={shortcut} />
            ) : null}{" "}
            {composer ? "Hide and resume" : "Toggle panel"}
          </span>
          <span className="flex items-center gap-1.5">
            <AppCommandShortcutPill
              ariaHidden={false}
              shortcut={{ label: controlShortcut("c") }}
            />{" "}
            Interrupt
          </span>
          <span className="flex items-center gap-1.5">
            <AppCommandShortcutPill
              ariaHidden={false}
              shortcut={{ label: endShortcut }}
            />{" "}
            End session
          </span>
          <button
            type="button"
            className="ml-auto rounded px-1 py-0.5 text-subtle-foreground hover:text-foreground"
            onClick={toggleHelp}
          >
            Got it
          </button>
        </div>
      ) : null}
      {children}
    </div>
  );
}
