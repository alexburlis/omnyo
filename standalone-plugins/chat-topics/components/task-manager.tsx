import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  experimental_Icon as Icon,
  experimental_ResponsiveDrawerShell as ResponsiveDrawerShell,
} from "@omnyo/plugin-sdk/app";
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
  const [compact, setCompact] = useState(false);
  const isOpen = popover.kind === "open" || popover.kind === "pending-close";
  const shown = isOpen || popover.kind === "exiting";
  const usage = useTaskUsage(isOpen);
  const usageRef = useRef(usage);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const longPressed = useRef(false);
  const restoringFocus = useRef(false);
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
    close();
    restoringFocus.current = true;
    trigger.current?.focus({ preventScroll: true });
    restoringFocus.current = false;
  }, [close]);

  const leave = () => dispatch({ type: "HOVER_LEAVE", compact });

  useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener("change", update);

    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    switch (popover.kind) {
      case "closed":
      case "open":
        return;
      case "pending-open": {
        const delay = popover.trigger === "touch" ? 450 : 250;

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
        }, 160);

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
    if (!isOpen) return;

    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss();
      }
    };

    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !trigger.current?.contains(event.target) &&
        !panel.current?.contains(event.target)
      )
        close();
    };

    window.addEventListener("keydown", keydown, true);

    if (!compact) window.addEventListener("pointerdown", outside, true);

    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [isOpen, compact, close, dismiss]);

  useLayoutEffect(() => {
    if (!shown || compact) return;
    const element = panel.current;
    const anchor = trigger.current;

    if (!element || !anchor) return;
    element.showPopover();

    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - element.offsetWidth - 8));
      element.style.left = `${left}px`;
      element.style.top = `${Math.max(8, rect.top - element.offsetHeight - 8)}px`;
    };

    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    window.addEventListener("resize", position);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);

      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [shown, compact]);

  const content = (
    <TaskOverview
      usage={popover.kind === "exiting" ? popover.frozenUsage : usage}
      onClose={dismiss}
      enabled={enabled}
      onToggle={() => setTaskManager(!enabled)}
    />
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        role="switch"
        aria-label="Task Manager"
        aria-description="Hover or focus for machine and process usage. Click to show or hide sidebar readings. On touch, hold for the overview."
        aria-haspopup="dialog"
        aria-checked={enabled}
        aria-controls={isOpen ? id : undefined}
        className="ct-task-toggle"
        data-placement={footer ? "footer" : "list"}
        onClick={() => {
          if (!longPressed.current) setTaskManager(!enabled);
          longPressed.current = false;
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch") return;
          dispatch({ type: "HOVER_ENTER" });
        }}
        onPointerLeave={leave}
        onPointerDown={(event) => {
          longPressed.current = false;

          if (event.pointerType === "touch") dispatch({ type: "TOUCH_HOLD_START" });
        }}
        onPointerUp={() => dispatch({ type: "TOUCH_HOLD_CANCEL" })}
        onPointerCancel={() => dispatch({ type: "TOUCH_HOLD_CANCEL" })}
        onContextMenu={(event) => {
          event.preventDefault();
          dispatch({ type: "OPEN_IMMEDIATE" });
        }}
        onFocus={(event) => {
          if (!restoringFocus.current && event.currentTarget.matches(":focus-visible"))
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
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            dispatch({ type: "OPEN_IMMEDIATE" });
          }
        }}
      >
        <Icon name="ChartColumn" aria-hidden className="size-4" />
      </button>
      {compact ? (
        <ResponsiveDrawerShell
          open={isOpen}
          onOpenChange={(next) =>
            dispatch(
              next
                ? { type: "OPEN_IMMEDIATE" }
                : { type: "CLOSE_IMMEDIATE", compact, frozenUsage: usageRef.current },
            )
          }
          srLabel="Task Manager overview"
          contentClassName="p-0"
        >
          <div
            id={id}
            ref={panel}
            className="ct-task-overview static w-full h-[min(460px,75dvh)] border-0 shadow-none animate-none"
          >
            {content}
          </div>
        </ResponsiveDrawerShell>
      ) : shown ? (
        <div
          data-state={isOpen ? "open" : "closed"}
          id={id}
          ref={panel}
          popover="manual"
          role="dialog"
          aria-label="Task Manager overview"
          className="ct-task-overview"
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
        </div>
      ) : null}
    </>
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
