import { HOVER_DELAY_MS } from "@omnyo/shared-ui/motion";
import { Switch } from "@omnyo/shared-ui/switch";
import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@omnyo/shared-ui/popover";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { hasOverlayPeer, observeOverlayPeer } from "./hint.tsx";
import type { ExperimentalSidebarFooterCardProps } from "@omnyo/plugin-sdk/app";
import {
  hostTaskManagerFooter,
  setTaskManager,
  transitionPopover,
  useTaskManager,
  useTaskManagerList,
} from "../lib/task-manager.ts";
import { useTaskUsage } from "../lib/use-task-usage.ts";
import { TaskOverview } from "./task-overview.tsx";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function TaskManagerToggle({ footer = false }: { footer?: boolean }) {
  const enabled = useTaskManager();
  const [popover, dispatch] = useReducer(transitionPopover, { kind: "closed" });
  const compact = useIsCompactViewport();
  const isOpen = popover.kind === "open" || popover.kind === "pending-close";
  const usage = useTaskUsage(isOpen);
  const usageRef = useRef(usage);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const longPressed = useRef(false);
  const pendingOverview = useRef(false);
  const restoringFocus = useRef(false);
  const returnFocus = useRef(false);
  const id = useId();

  useLayoutEffect(() => {
    usageRef.current = usage;
  });

  const cancelClose = useCallback(() => dispatch({ type: "CANCEL_CLOSE" }), []);

  const close = useCallback(
    () => dispatch({ type: "CLOSE_IMMEDIATE", compact, frozenUsage: usageRef.current }),
    [compact],
  );

  const dismiss = useCallback(() => {
    if (!compact) returnFocus.current = true;
    close();
  }, [close, compact]);

  const leave = () => dispatch({ type: "HOVER_LEAVE", compact });

  useEffect(() => {
    switch (popover.kind) {
      case "closed":
      case "open":
        return;
      case "pending-open": {
        const delay =
          popover.trigger === "touch" ? HOVER_DELAY_MS.longPress : HOVER_DELAY_MS.preview;

        const timer = setTimeout(() => {
          if (popover.trigger === "touch") longPressed.current = true;
          dispatch({ type: "OPEN_TIMER_FIRED" });
        }, delay);

        return () => clearTimeout(timer);
      }

      case "pending-close": {
        const timer = setTimeout(() => {
          const focused = document.activeElement;

          const keepOpen =
            focused?.matches(":focus-visible") === true &&
            (panel.current?.contains(focused) === true || focused === trigger.current);

          dispatch({
            type: "CLOSE_TIMER_FIRED",
            keepOpen,
            frozenUsage: usageRef.current,
          });
        }, HOVER_DELAY_MS.close);

        return () => clearTimeout(timer);
      }

      case "exiting": {
        const duration = panel.current ? getComputedStyle(panel.current).animationDuration : "0s";
        const parsed = Number.parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000);
        const delay = Number.isFinite(parsed) ? parsed : 0;
        const timer = setTimeout(() => dispatch({ type: "EXIT_DONE" }), delay);

        return () => clearTimeout(timer);
      }

      default:
        return assertNever(popover);
    }
  }, [popover]);

  useEffect(() => {
    if (!isOpen || !trigger.current) return;
    const anchor = trigger.current;

    const stop = observeOverlayPeer(() => {
      if (!anchor.isConnected || (!compact && hasOverlayPeer(anchor, panel.current))) close();
    });

    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            if (entry && entry.intersectionRatio === 0) close();
          });

    observer?.observe(anchor);

    return () => {
      stop();
      observer?.disconnect();
    };
  }, [isOpen, close, compact]);

  function focusOverview() {
    requestAnimationFrame(() => {
      panel.current?.querySelector<HTMLElement>("button, select")?.focus({ preventScroll: true });
    });
  }

  const content = (
    <TaskOverview
      usage={popover.kind === "exiting" ? popover.frozenUsage : usage}
      onClose={dismiss}
      enabled={enabled}
      onToggle={() => setTaskManager(!enabled)}
    />
  );

  return (
    <Popover
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <ContextMenu
        modal={false}
        onOpenChange={(open) => {
          if (open) close();
        }}
      >
        <PopoverAnchor asChild>
          <ContextMenuTrigger
            asChild
            shouldOpen={(event) => {
              if (
                !("pointerType" in event.nativeEvent) ||
                event.nativeEvent.pointerType !== "touch"
              )
                return true;
              event.preventDefault();
              longPressed.current = true;
              dispatch({ type: "OPEN_IMMEDIATE" });

              return false;
            }}
          >
            <Switch asChild checked={enabled}>
              <button
                ref={trigger}
                type="button"
                aria-label="Task Manager"
                aria-description="Hover or focus for machine and process usage. Click to show or hide sidebar readings. On touch, hold for the overview."
                aria-haspopup="dialog"
                aria-controls={isOpen ? id : undefined}
                aria-expanded={isOpen}
                className="ct-task-toggle"
                data-placement={footer ? "footer" : "list"}
                onClick={() => {
                  if (!longPressed.current) setTaskManager(!enabled);
                  longPressed.current = false;
                }}
                onPointerEnter={(event) => {
                  if (
                    event.pointerType === "touch" ||
                    hasOverlayPeer(event.currentTarget, panel.current)
                  )
                    return;
                  dispatch({ type: "HOVER_ENTER" });
                }}
                onPointerLeave={leave}
                onPointerDown={(event) => {
                  longPressed.current = false;

                  if (event.pointerType === "touch") dispatch({ type: "TOUCH_HOLD_START" });
                }}
                onPointerUp={() => dispatch({ type: "TOUCH_HOLD_CANCEL" })}
                onPointerCancel={() => dispatch({ type: "TOUCH_HOLD_CANCEL" })}
                onFocus={(event) => {
                  if (
                    !restoringFocus.current &&
                    event.currentTarget.matches(":focus-visible") &&
                    !hasOverlayPeer(event.currentTarget, panel.current)
                  )
                    dispatch({ type: "OPEN_IMMEDIATE" });
                }}
                onBlur={(event) => {
                  if (
                    !(event.relatedTarget instanceof Node) ||
                    !panel.current?.contains(event.relatedTarget)
                  )
                    leave();
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "ArrowUp" ||
                    event.key === "ArrowDown" ||
                    (event.key === "Tab" && !event.shiftKey && isOpen && !compact)
                  ) {
                    event.preventDefault();
                    dispatch({ type: "OPEN_IMMEDIATE" });
                    focusOverview();
                  }
                }}
              >
                <Icon name="ChartColumn" aria-hidden className="size-4" />
              </button>
            </Switch>
          </ContextMenuTrigger>
        </PopoverAnchor>
        <ContextMenuContent
          aria-label="Task Manager"
          size="compact"
          onCloseAutoFocus={(event) => {
            if (!pendingOverview.current) return;
            pendingOverview.current = false;
            event.preventDefault();
            dispatch({ type: "OPEN_IMMEDIATE" });
            focusOverview();
          }}
        >
          <ContextMenuItem
            onSelect={() => {
              pendingOverview.current = true;
            }}
          >
            <Icon name="ChartColumn" aria-hidden />
            Task Manager overview
          </ContextMenuItem>
          <ContextMenuCheckboxItem checked={enabled} onCheckedChange={setTaskManager}>
            Show usage in sidebar
          </ContextMenuCheckboxItem>
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent
        id={id}
        ref={panel}
        role={compact ? undefined : "dialog"}
        aria-label="Task Manager overview"
        mobileTitle="Task Manager overview"
        mobileClassName="p-0"
        className={
          compact
            ? "ct-task-overview h-[min(460px,75dvh)] w-full border-0 shadow-none animate-none"
            : "ct-task-overview h-[min(362px,var(--radix-popover-content-available-height))] w-[352px] max-w-(--radix-popover-content-available-width)"
        }
        side="top"
        align="start"
        sideOffset={FLOATING_PLACEMENT.gap.detached}
        hideWhenDetached
        updatePositionStrategy="always"
        inert={!isOpen}
        aria-hidden={!isOpen}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={() => {
          if (!compact) returnFocus.current = true;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();

          if (returnFocus.current) {
            restoringFocus.current = true;
            trigger.current?.focus({ preventScroll: true });
            restoringFocus.current = false;
          }

          returnFocus.current = false;
        }}
        onInteractOutside={(event) => {
          if (event.target instanceof Node && trigger.current?.contains(event.target))
            event.preventDefault();
        }}
        onPointerEnter={cancelClose}
        onPointerLeave={leave}
        onFocus={cancelClose}
        onBlur={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            leave();
        }}
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

function FooterTaskManager() {
  const hasList = useTaskManagerList();
  useLayoutEffect(() => (hasList ? hostTaskManagerFooter() : undefined), [hasList]);

  return hasList ? <TaskManagerToggle footer /> : null;
}

export function TaskManagerCard({ experimental_placement }: ExperimentalSidebarFooterCardProps) {
  const probe = useRef<HTMLSpanElement>(null);
  const [underSidebar, setUnderSidebar] = useState(false);
  useLayoutEffect(() => {
    setUnderSidebar((probe.current?.closest('[data-footer-region="sidebar"]') ?? null) !== null);
  }, []);

  if (experimental_placement !== "footer") return null;

  return underSidebar ? <FooterTaskManager /> : <span ref={probe} hidden />;
}
