import { Component, createRef, type ComponentPropsWithoutRef } from "react";

interface ListMotionProps extends ComponentPropsWithoutRef<"div"> {
  activeId: string | null;
  scopeKey: string | null;
  foldState: object;
  motionOrder?: string;
  orderFrozen?: boolean;
}

interface Captured {
  top: number;
  height: number;
}

interface SelectionSnapshot {
  id: string;
  rect: DOMRect;
  row: HTMLElement;
  destination?: DOMRect;
}

const duration = 180;

export class ListMotion extends Component<ListMotionProps> {
  private root = createRef<HTMLDivElement>();
  private scroll: HTMLElement | null = null;
  private held = new Set<number>();
  private dragging = false;
  private painted: ReadonlyMap<string, Captured> | null = null;
  private ordered: string | null = null;
  private frame: number | null = null;
  private resize: ResizeObserver | null = null;
  private lastScrollTop = 0;
  private measuredScrollTop = 0;
  private lastObservedWidth = -1;

  private stopSelection: (() => void) | null = null;
  private stopDeparture: (() => void) | null = null;
  private exiting: SelectionSnapshot | null = null;
  private departing: SelectionSnapshot | null = null;

  componentDidMount() {
    this.scroll = this.root.current?.closest<HTMLElement>(".ct-list") ?? null;
    this.scroll?.addEventListener("scroll", this.onScroll, { passive: true });
    this.root.current?.addEventListener("pointerdown", this.press, true);
    this.root.current?.addEventListener("dragstart", this.startDrag, true);
    document.addEventListener("dragend", this.endDrag, true);
    document.addEventListener("pointerup", this.release, true);
    document.addEventListener("pointercancel", this.release, true);
    this.ordered = this.order();
    this.resize = new ResizeObserver((entries) => {
      const entry = entries[0];

      const width = entry?.borderBoxSize?.[0]?.inlineSize ?? entry?.contentRect.width;

      if (
        width !== undefined &&
        Math.abs(width - this.lastObservedWidth) < 0.5 &&
        this.ordered === this.order()
      ) {
        return;
      }

      if (width !== undefined) this.lastObservedWidth = width;
      this.paint();
    });

    if (this.root.current !== null) this.resize.observe(this.root.current);
    this.paint();
  }

  componentWillUnmount() {
    this.stopDeparture?.();
    this.stopSelection?.();
    this.resize?.disconnect();

    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.scroll?.removeEventListener("scroll", this.onScroll);
    this.root.current?.removeEventListener("pointerdown", this.press, true);
    this.root.current?.removeEventListener("dragstart", this.startDrag, true);
    document.removeEventListener("dragend", this.endDrag, true);
    document.removeEventListener("pointerup", this.release, true);
    document.removeEventListener("pointercancel", this.release, true);
  }

  private press = (event: PointerEvent) => {
    this.held.add(event.pointerId);
  };

  private release = (event: PointerEvent) => {
    this.held.delete(event.pointerId);

    if (event.type === "pointerup") this.dragging = false;
  };

  private startDrag = (event: DragEvent) => {
    this.dragging = true;
    setTimeout(() => {
      if (event.defaultPrevented) this.dragging = false;
    }, 0);
  };

  private endDrag = () => {
    this.dragging = false;
  };

  private direct() {
    return this.held.size > 0 || this.dragging || document.body.dataset.sidebarDragging === "true";
  }

  private rows() {
    return Array.from(
      this.root.current?.querySelectorAll<HTMLElement>("[data-chat-motion-key]") ?? [],
    );
  }

  private order(rows = this.rows()) {
    return rows.map((element) => element.dataset.chatMotionKey ?? "").join("\n");
  }

  private isHiddenOrClosing() {
    return (
      (typeof document !== "undefined" && document.hidden) ||
      (this.root.current?.closest(
        '[inert], [data-sidebar-mobile-closing="true"], [data-sidebar-state="collapsed"]',
      ) ?? null) !== null
    );
  }

  private onScroll = () => {
    const previousScrollTop = this.lastScrollTop;
    const nextScrollTop = this.scroll?.scrollTop ?? 0;
    this.lastScrollTop = nextScrollTop;

    if (
      Math.abs(nextScrollTop - this.measuredScrollTop) > 32 ||
      (previousScrollTop === 0 && nextScrollTop > 0)
    )
      this.paint();
  };

  private paint = () => {
    if (this.frame !== null || this.isHiddenOrClosing()) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;

      if (this.isHiddenOrClosing()) return;
      const scrollTop = this.scroll?.scrollTop ?? 0;
      this.lastScrollTop = scrollTop;
      this.measuredScrollTop = scrollTop;
      const rows = this.rows();
      this.ordered = this.order(rows);
      this.painted = this.measure(rows);
    });
  };

  private measure(rows = this.rows()) {
    const viewport = this.scroll?.getBoundingClientRect();
    const origin = this.root.current?.getBoundingClientRect();
    const captured = new Map<string, Captured>();

    for (const element of rows) {
      const key = element.dataset.chatMotionKey;

      if (key === undefined) continue;
      const rect = element.getBoundingClientRect();

      if (
        origin === undefined ||
        rect.height === 0 ||
        (viewport !== undefined &&
          (rect.bottom < viewport.top - 32 || rect.top > viewport.bottom + 32))
      )
        continue;
      captured.set(key, { top: rect.top - origin.top, height: rect.height });
    }

    return captured;
  }

  private surface(id: string | null) {
    return id === null
      ? null
      : (this.root.current
          ?.querySelector(`[data-sidebar-thread-id="${CSS.escape(id)}"]`)
          ?.closest<HTMLElement>(".ct-row, .ctf-row-surface, .ctf-kid-row") ?? null);
  }

  getSnapshotBeforeUpdate(previous: ListMotionProps): SelectionSnapshot | null {
    if (
      (previous.activeId === this.props.activeId &&
        previous.motionOrder === this.props.motionOrder) ||
      previous.scopeKey !== this.props.scopeKey ||
      previous.foldState !== this.props.foldState ||
      this.direct() ||
      this.isHiddenOrClosing() ||
      window.matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)").matches
    )
      return null;

    // Navigation and optimistic removal can commit in either order.
    if (previous.activeId === this.props.activeId && this.departing) return this.departing;
    const id = previous.activeId;
    const row = this.surface(id);

    if (!row || !id) return this.exiting?.id === id ? this.exiting : null;
    const rect = row.getBoundingClientRect();
    const viewport = this.scroll?.getBoundingClientRect();

    if (!rect.height || (viewport && (rect.bottom <= viewport.top || rect.top >= viewport.bottom)))
      return null;

    return {
      id,
      row,
      rect,
      destination: this.surface(this.props.activeId)?.getBoundingClientRect(),
    };
  }

  private moveSelection(previous: ListMotionProps, snapshot: SelectionSnapshot | null) {
    const root = this.root.current;

    if (!root || !snapshot) {
      // Folding hides real rows in one commit. Never replay an archive exit over the next heading.
      const folded = previous.foldState !== this.props.foldState;

      if (folded) this.stopDeparture?.();

      if (
        folded ||
        previous.scopeKey !== this.props.scopeKey ||
        previous.activeId !== this.props.activeId
      ) {
        this.stopSelection?.();
        this.departing = null;
        this.exiting = null;
      }

      return;
    }

    const removed = !this.surface(snapshot.id);

    if (!removed && previous.activeId === this.props.activeId) return;

    const target = this.surface(this.props.activeId);
    const end = target?.getBoundingClientRect();
    const origin = root.getBoundingClientRect();
    const start = root.querySelector(".ct-highlight")?.getBoundingClientRect() ?? snapshot.rect;
    this.stopSelection?.();
    this.departing = null;

    const decorate = (className: string, rect: DOMRect) => {
      const layer = document.createElement("span");
      layer.className = className;
      layer.setAttribute("aria-hidden", "true");
      Object.assign(layer.style, {
        left: `${rect.left - origin.left}px`,
        top: `${rect.top - origin.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      root.prepend(layer);

      return layer;
    };

    if (removed && snapshot !== this.exiting) {
      const title = snapshot.row.querySelector(
        ".ct-row-title, .ctf-title, .ctf-kid-title",
      )?.textContent;

      if (title) {
        const exit = decorate("ct-departure", snapshot.rect);
        exit.textContent = title;

        const fold = exit.animate(
          [
            { opacity: 1, transform: "none" },
            { opacity: 0, transform: "translate(12%, 5px) scale(.72, .5)" },
          ],
          { duration: 150, easing: "ease-in" },
        );

        this.stopDeparture?.();
        this.exiting = snapshot;

        const clearExit = () => {
          exit.remove();

          if (this.exiting === snapshot) {
            this.exiting = null;
            this.stopDeparture = null;
          }
        };

        fold.onfinish = fold.oncancel = clearExit;
        this.stopDeparture = () => {
          fold.cancel();
          clearExit();
        };
      }
    }

    if (!target || !end?.height || !end.width || !start.width) return;
    const style = getComputedStyle(target);
    const layer = decorate("ct-highlight", end);
    layer.style.backgroundColor = style.backgroundColor;
    layer.style.backgroundImage = style.backgroundImage;

    const hidden = target.animate(
      [
        { backgroundColor: "transparent", backgroundImage: "none" },
        { backgroundColor: "transparent", backgroundImage: "none" },
      ],
      duration,
    );

    const from = `translate(${start.left - end.left}px,${start.top - end.top}px) scale(${start.width / end.width},${start.height / end.height})`;
    const frames: Keyframe[] = [{ transform: from }];

    // The following chat often takes exactly the same slot. Follow its direction
    // briefly before settling, without moving the real hit target.
    if (removed && Math.abs(start.top - end.top) < 2) {
      const direction = Math.sign((snapshot.destination?.top ?? end.top + 1) - start.top) || 1;
      frames.push({ transform: `translateY(${direction * 8}px) scale(.98, .93)`, offset: 0.4 });
    }

    frames.push({ transform: "none" });
    const glide = layer.animate(frames, { duration, easing: "cubic-bezier(.22,.7,.25,1)" });

    if (!removed) this.departing = snapshot;

    const clear = () => {
      hidden.cancel();
      layer.remove();

      if (this.stopSelection === stop) {
        this.stopSelection = null;
        this.departing = null;
        this.exiting = null;
      }
    };

    const stop = () => {
      glide.cancel();
      clear();
    };

    this.stopSelection = stop;
    glide.onfinish = clear;
  }

  componentDidUpdate(
    previousProps: ListMotionProps,
    _state: Readonly<object>,
    snapshot: SelectionSnapshot | null,
  ) {
    this.moveSelection(previousProps, snapshot);
    const before = this.painted;
    const rescoped = previousProps.scopeKey !== this.props.scopeKey;
    const frozen = this.props.orderFrozen === true;
    const hiddenOrClosing = this.isHiddenOrClosing();

    const canAnchor =
      before !== null &&
      !rescoped &&
      !frozen &&
      !hiddenOrClosing &&
      !this.direct() &&
      this.scroll !== null &&
      this.lastScrollTop > 0;

    const orderUnchanged =
      !rescoped &&
      !hiddenOrClosing &&
      before !== null &&
      this.props.motionOrder !== undefined &&
      this.props.motionOrder === previousProps.motionOrder;

    if (orderUnchanged) {
      if (canAnchor && this.lastScrollTop !== this.measuredScrollTop) this.paint();

      return;
    }

    if (!canAnchor) {
      if (!frozen && (!hiddenOrClosing || rescoped || before === null)) {
        const rows = this.rows();
        const order = this.order(rows);

        const unchangedAtTop =
          !rescoped && !hiddenOrClosing && before !== null && order === this.ordered;

        this.ordered = order;

        if (unchangedAtTop) return;
      }

      this.paint();

      return;
    }

    const rows = this.rows();
    const order = this.order(rows);

    if (order === this.ordered) {
      if (this.lastScrollTop !== this.measuredScrollTop) this.paint();

      return;
    }

    this.ordered = order;
    const viewport = this.scroll?.getBoundingClientRect();

    if (viewport !== undefined) {
      const originTop = this.root.current?.getBoundingClientRect().top ?? 0;
      const viewTop = viewport.top - originTop;
      const viewBottom = viewport.bottom - originTop;

      this.anchorTopVisible(rows, before, originTop, viewTop, viewBottom);
      this.measuredScrollTop = this.scroll?.scrollTop ?? 0;
      this.lastScrollTop = this.measuredScrollTop;
    }

    this.paint();
  }

  private anchorTopVisible(
    rows: readonly HTMLElement[],
    captured: ReadonlyMap<string, Captured>,
    originTop: number,
    viewTop: number,
    viewBottom: number,
  ) {
    const scroll = this.scroll;

    if (scroll === null || scroll.scrollTop <= 0) return;

    // A section inserted above the viewport can move an unmeasured row
    // into the first slot. Anchor to a surviving, previously visible row.
    for (const element of rows) {
      const key = element.dataset.chatMotionKey;
      const previous = key === undefined ? undefined : captured.get(key);

      if (
        !previous ||
        previous.top + previous.height <= viewTop + 0.5 ||
        previous.top >= viewBottom
      )
        continue;

      const rect = element.getBoundingClientRect();

      if (!rect.height) continue;
      const delta = rect.top - originTop - previous.top;

      if (Math.abs(delta) <= 0.5) return;
      const limit = scroll.scrollHeight - scroll.clientHeight;
      const target = Math.min(limit, Math.max(0, scroll.scrollTop + delta));

      if (Math.abs(target - scroll.scrollTop) <= 0.5) return;
      scroll.scrollTop = target;
      this.lastScrollTop = target;

      return;
    }
  }

  render() {
    const {
      activeId: _activeId,
      scopeKey: _scopeKey,
      foldState: _foldState,
      motionOrder: _motionOrder,
      orderFrozen: _orderFrozen,
      ...props
    } = this.props;

    return <div {...props} ref={this.root} style={{ overflowAnchor: "none", ...props.style }} />;
  }
}
