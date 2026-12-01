import {
  TouchSensor,
  type SensorProps,
  type TouchSensorOptions,
} from "@dnd-kit/core";
import { flushSync } from "react-dom";
import {
  beginLongPress,
  isLongPressStill,
  trackLongPressScrolls,
} from "@/components/ui/long-press-guards";

const TOUCH_HOLD_DELAY_MS = 500;

const TOUCH_DRAG_DISTANCE_PX = 12;

const TOUCH_HOLD_TOLERANCE_PX = 6;

type TouchSensorPhase =
  | {
      kind: "holding";
      timer: ReturnType<typeof setTimeout>;
      press: NonNullable<ReturnType<typeof beginLongPress>>;
    }
  | { kind: "armed" }
  | { kind: "dragging" }
  | { kind: "idle" }
  | { kind: "detached" };

export class SidebarTouchSensor {
  static activators = TouchSensor.activators;

  autoScrollEnabled = true;
  private readonly props: SensorProps<TouchSensorOptions>;
  private readonly document: Document;
  private readonly touchTarget: GlobalEventHandlers;
  private readonly activator: HTMLElement | null;
  private readonly armedChip: HTMLElement | null;
  private readonly initialCoordinates: { x: number; y: number };
  private phase: TouchSensorPhase = { kind: "idle" };

  constructor(props: SensorProps<TouchSensorOptions>) {
    this.props = props;
    const event = props.event;

    if (!(event instanceof TouchEvent) || event.touches.length !== 1) {
      throw new Error("SidebarTouchSensor requires a single touch");
    }

    const touch = event.touches[0];
    this.initialCoordinates = { x: touch.clientX, y: touch.clientY };
    this.document =
      event.target instanceof Node
        ? (event.target.ownerDocument ?? document)
        : document;
    this.touchTarget =
      event.target instanceof HTMLElement || event.target instanceof SVGElement
        ? event.target
        : this.document;
    this.activator =
      props.activeNode.activatorNode.current ?? props.activeNode.node.current;
    this.armedChip =
      this.activator?.querySelector("[data-sidebar-touch-armed-chip]") ?? null;
    this.touchTarget.addEventListener("touchmove", this.handleMove, {
      passive: false,
    });
    this.touchTarget.addEventListener("touchend", this.handleEnd);
    this.touchTarget.addEventListener("touchcancel", this.handleCancel);
    this.document.addEventListener("keydown", this.handleKeyDown);
    this.document.addEventListener("visibilitychange", this.handleCancel);
    this.document.defaultView?.addEventListener("blur", this.handleCancel);
    this.document.defaultView?.addEventListener("resize", this.handleCancel);

    const pressTarget =
      this.activator ?? (event.target instanceof Element ? event.target : null);

    const press =
      pressTarget === null
        ? null
        : beginLongPress(pressTarget, touch.clientX, touch.clientY);

    if (press === null) return;

    const timer = setTimeout(() => {
      if (this.phase.kind !== "holding" || !isLongPressStill(press)) {
        this.handleCancel();

        return;
      }

      this.phase = { kind: "armed" };
      this.activator?.setAttribute("data-sidebar-touch-armed", "true");

      if (this.armedChip) {
        const rect = this.armedChip.getBoundingClientRect();
        this.armedChip.style.transform = `translate(${this.initialCoordinates.x - rect.left - rect.width / 2}px, ${this.initialCoordinates.y - rect.top - rect.height / 2}px)`;
      }
    }, TOUCH_HOLD_DELAY_MS);

    this.phase = { kind: "holding", timer, press };
  }

  private readonly handleMove = (event: TouchEvent): void => {
    if (this.phase.kind === "detached") return;

    const touch = event.touches[0];

    if (!touch || event.touches.length !== 1) {
      this.handleCancel();

      return;
    }

    const coordinates = { x: touch.clientX, y: touch.clientY };

    const distance = Math.hypot(
      coordinates.x - this.initialCoordinates.x,
      coordinates.y - this.initialCoordinates.y,
    );

    if (this.phase.kind === "idle" || this.phase.kind === "holding") {
      if (distance > TOUCH_HOLD_TOLERANCE_PX) this.handleCancel();

      return;
    }

    if (event.cancelable) event.preventDefault();

    if (this.phase.kind === "armed") {
      if (distance <= TOUCH_DRAG_DISTANCE_PX) return;
      this.phase = { kind: "dragging" };
      this.activator?.removeAttribute("data-sidebar-touch-armed");
      flushSync(() => this.props.onStart(this.initialCoordinates));
    }

    this.props.onMove(coordinates);
  };

  private readonly handleEnd = (): void => {
    const dragging = this.detach();

    if (!dragging) this.props.onAbort(this.props.active);
    this.props.onEnd();
  };

  private readonly handleCancel = (): void => {
    const dragging = this.detach();

    if (!dragging) this.props.onAbort(this.props.active);
    this.props.onCancel();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.code === "Escape") this.handleCancel();
  };

  private detach(): boolean {
    const previous = this.phase;
    this.phase = { kind: "detached" };

    if (previous.kind === "holding") {
      clearTimeout(previous.timer);
    }

    this.activator?.removeAttribute("data-sidebar-touch-armed");
    this.armedChip?.style.removeProperty("transform");
    this.touchTarget.removeEventListener("touchmove", this.handleMove);
    this.touchTarget.removeEventListener("touchend", this.handleEnd);
    this.touchTarget.removeEventListener("touchcancel", this.handleCancel);
    this.document.removeEventListener("keydown", this.handleKeyDown);
    this.document.removeEventListener("visibilitychange", this.handleCancel);
    this.document.defaultView?.removeEventListener("blur", this.handleCancel);
    this.document.defaultView?.removeEventListener("resize", this.handleCancel);

    return previous.kind === "dragging";
  }

  static setup(): () => void {
    if (typeof window === "undefined") {
      return () => {};
    }

    trackLongPressScrolls(window);
    const noop = () => {};

    window.addEventListener("touchmove", noop, {
      capture: false,
      passive: false,
    });

    return () => {
      window.removeEventListener("touchmove", noop);
    };
  }
}
