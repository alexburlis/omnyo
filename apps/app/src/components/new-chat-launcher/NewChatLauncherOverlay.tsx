import {
  Activity,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useAtom, useStore } from "jotai";
import { useLocation, type Location } from "react-router-dom";
import type { KeyboardCommandId } from "@omnyo/domain";
import { Icon } from "@omnyo/shared-ui/icon";
import { OmnyoLogo } from "@/components/ui/omnyo-logo";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  COMPOSER_SHORTCUT_COMMANDS,
  useComposerShortcutCapture,
} from "@/components/commands/composer-shortcut-capture";
import type { PromptBoxHandle } from "@/components/promptbox/PromptBoxInternal";
import { appToast } from "@/components/ui/app-toast";
import { whenCriticalLoadsSettled } from "@/lib/split-load";
import { nextTypedAhead } from "@/lib/typed-ahead";
import type { LauncherCloseReason } from "./LauncherComposer";
import { LazyLauncherComposer } from "./LazyLauncherComposer";
import {
  closeNewChatLauncher,
  isPendingChatResolution,
  NEW_CHAT_LAUNCHER_PANEL_CLASS,
  NEW_CHAT_LAUNCHER_WIDTH_CLASS,
  newChatLauncherAtom,
  openNewChatLauncher,
} from "./new-chat-launcher";

const UNOPENED_FAILURE_TITLE = "Couldn't start the chat.";

type LauncherExit = "send" | "dismiss";

const LAUNCHER_SHORTCUT_COMMANDS: readonly KeyboardCommandId[] = [
  "thread.new",
  ...COMPOSER_SHORTCUT_COMMANDS,
];

function useCloseOnLocationChange(
  active: boolean,
  location: Location,
  onChange: () => void,
) {
  const lastLocation = useRef<Location | null>(null);

  useEffect(() => {
    if (!active) {
      lastLocation.current = null;

      return;
    }

    const previous = lastLocation.current;
    lastLocation.current = location;

    if (
      previous !== null &&
      previous.key !== location.key &&
      !isPendingChatResolution(previous.pathname, location.pathname)
    ) {
      onChange();
    }
  }, [active, location, onChange]);
}

const LAUNCHER_FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function trapTabFocus(
  container: HTMLElement,
  event: ReactKeyboardEvent<HTMLElement>,
): void {
  if (
    event.key !== "Tab" ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !(event.target instanceof Node) ||
    !container.contains(event.target)
  ) {
    return;
  }

  const focusable = Array.from(
    container.querySelectorAll<HTMLElement>(LAUNCHER_FOCUSABLE_SELECTOR),
  ).filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.checkVisibility?.({ visibilityProperty: true }) !== false &&
      element.closest("[hidden], [inert], [aria-hidden='true']") === null,
  );

  const first = focusable[0];
  const last = focusable.at(-1);

  if (first === undefined || last === undefined) return;

  const active = document.activeElement;

  if (event.shiftKey) {
    if (active === first || active === container) {
      event.preventDefault();
      last.focus();
    }

    return;
  }

  if (active === last) {
    event.preventDefault();
    first.focus();
  }
}

export function NewChatLauncherOverlay() {
  const store = useStore();
  const [launcher, setLauncher] = useAtom(newChatLauncherAtom);
  const isCompact = useIsCompactViewport();
  const location = useLocation();
  const promptBoxRef = useRef<PromptBoxHandle | null>(null);
  const closeReason = useRef<LauncherCloseReason>("dismissed");
  const typedAhead = useRef("");
  const [exit, setExit] = useState<LauncherExit>("dismiss");
  const open = launcher.open;
  const content = useRef<HTMLDivElement>(null);
  const [hasOpened, setHasOpened] = useState(open);

  if (open && !hasOpened) {
    setHasOpened(true);
  }

  // INVARIANT: The drawer receives hardware keys before the lazy editor mounts.
  useEffect(() => {
    if (!isCompact || !open) return;

    function capture(event: KeyboardEvent) {
      if (
        !(event.target instanceof HTMLElement) ||
        !event.target.matches(".omnyo-new-chat-sheet") ||
        event.defaultPrevented ||
        event.isComposing
      )
        return;
      const next = nextTypedAhead(typedAhead.current, event);

      if (next === null) return;
      typedAhead.current = next;
      event.preventDefault();
    }

    document.addEventListener("keydown", capture);

    return () => document.removeEventListener("keydown", capture);
  }, [open, isCompact]);

  const reopenOnNewThread = useCallback(
    (command: KeyboardCommandId) => {
      if (command !== "thread.new") return false;
      content.current
        ?.querySelector<HTMLButtonElement>("[data-end-destination-search]")
        ?.click();
      setLauncher(openNewChatLauncher);

      return true;
    },
    [setLauncher],
  );

  const captureShortcut = useComposerShortcutCapture(
    LAUNCHER_SHORTCUT_COMMANDS,
    reopenOnNewThread,
  );

  const close = useCallback(
    (reason: LauncherCloseReason) => {
      if (!store.get(newChatLauncherAtom).open) return;
      closeReason.current = reason;
      typedAhead.current = "";
      setExit(reason === "dismissed" ? "dismiss" : "send");

      const focused = document.activeElement;

      if (
        reason === "opened" &&
        focused instanceof HTMLElement &&
        focused.closest(".omnyo-new-chat-launcher") !== null
      ) {
        focused.blur();
      }

      setLauncher(closeNewChatLauncher);
    },
    [setLauncher, store],
  );

  const dismiss = useCallback(() => close("dismissed"), [close]);

  const reportUnopenedFailure = useCallback(() => {
    appToast.error(UNOPENED_FAILURE_TITLE, {
      action: {
        label: "Reopen",
        onClick: () => setLauncher(openNewChatLauncher),
      },
    });
  }, [setLauncher]);

  useCloseOnLocationChange(open, location, dismiss);

  useEffect(() => {
    if (isCompact || LazyLauncherComposer.isLoaded()) return;
    let cancelled = false;

    void whenCriticalLoadsSettled().then(() => {
      if (!cancelled && !LazyLauncherComposer.isLoaded()) {
        void LazyLauncherComposer.preloadWhenIdle();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [isCompact]);

  return (
    <Dialog
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      {open && !isCompact ? (
        <div
          aria-hidden="true"
          data-state="open"
          className="omnyo-spotlight-backdrop omnyo-new-chat-backdrop"
          onClick={dismiss}
        />
      ) : null}
      <DialogContent
        ref={content}
        forceMount={hasOpened ? true : undefined}
        hideCloseButton
        aria-describedby={undefined}
        aria-hidden={!open || undefined}
        inert={!open}
        data-launcher-exit={exit}
        className={`omnyo-new-chat-launcher min-w-0 gap-0 p-0 ${isCompact ? "overflow-y-auto" : "omnyo-spotlight translate-y-0 overflow-visible"} ${NEW_CHAT_LAUNCHER_WIDTH_CLASS} ${NEW_CHAT_LAUNCHER_PANEL_CLASS}`}
        compactContentClassName="omnyo-new-chat-sheet mx-auto border-0 bg-transparent"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const panel = content.current;

          if (!panel || panel.contains(document.activeElement)) return;
          (
            panel.querySelector<HTMLElement>('[contenteditable="true"]') ??
            panel
          ).focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) {
            event.preventDefault();

            return;
          }

          const done = content.current?.querySelector<HTMLButtonElement>(
            "[data-end-destination-search]",
          );

          if (done) {
            event.preventDefault();
            done.click();
          }
        }}
        onKeyDownCapture={captureShortcut}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.defaultPrevented ||
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          )
            return;

          if (
            (event.metaKey || event.ctrlKey) &&
            event.key.toLowerCase() === "f"
          ) {
            const search = event.currentTarget.querySelector<HTMLButtonElement>(
              "[data-find-destinations]",
            );

            if (search) {
              event.preventDefault();
              event.stopPropagation();
              search.click();

              return;
            }
          }

          if (!isCompact) trapTabFocus(event.currentTarget, event);

          if (event.target !== event.currentTarget) {
            return;
          }

          const next = nextTypedAhead(typedAhead.current, event);

          if (next === null) return;
          typedAhead.current = next;

          if (event.key !== "Backspace") event.preventDefault();
        }}
        onFocus={(event) => {
          if (
            typedAhead.current === "" ||
            !(event.target instanceof HTMLElement) ||
            event.target.getAttribute("contenteditable") !== "true"
          ) {
            return;
          }

          promptBoxRef.current?.insertTypedText(typedAhead.current);
          typedAhead.current = "";
        }}
        onCloseAutoFocus={(event) => {
          if (closeReason.current === "opened") event.preventDefault();
        }}
      >
        <header className="flex items-center gap-2 px-4 py-2">
          <OmnyoLogo className="size-5" />
          <DialogTitle className="text-[15px]">New chat</DialogTitle>
          <DialogClose
            aria-label="Close new chat"
            className="ml-auto grid size-8 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-10"
          >
            <Icon name="X" aria-hidden className="size-4" />
          </DialogClose>
        </header>
        {hasOpened ? (
          <Activity mode={open ? "visible" : "hidden"}>
            <LazyLauncherComposer
              focusRequest={launcher.focusRequest}
              promptBoxRef={promptBoxRef}
              onClose={close}
              onUnopenedFailure={reportUnopenedFailure}
            />
          </Activity>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
