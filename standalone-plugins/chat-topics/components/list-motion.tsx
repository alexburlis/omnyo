import { Component, createRef, type ComponentPropsWithoutRef } from "react";

interface ListMotionProps extends ComponentPropsWithoutRef<"div"> {
  scopeKey: string | null;
  motionOrder?: string;
  orderFrozen?: boolean;
}

interface Captured {
  top: number;
  height: number;
}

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

    if (previousScrollTop === 0 && nextScrollTop > 0) this.paint();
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

  componentDidUpdate(previousProps: ListMotionProps) {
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

    const topVisible = this.findTopVisibleRow(rows, originTop, viewTop, viewBottom);

    if (topVisible === null) return;
    const { key, top, rect } = topVisible;
    const previous = captured.get(key)?.top;

    if (previous === undefined || rect.height === 0) return;
    const delta = top - previous;

    if (Math.abs(delta) <= 0.5) return;
    const limit = scroll.scrollHeight - scroll.clientHeight;
    const target = Math.min(limit, Math.max(0, scroll.scrollTop + delta));

    if (Math.abs(target - scroll.scrollTop) <= 0.5) return;
    scroll.scrollTop = target;
    this.lastScrollTop = target;
  }

  private findTopVisibleRow(
    rows: readonly HTMLElement[],
    originTop: number,
    viewTop: number,
    viewBottom: number,
  ): { key: string; top: number; rect: DOMRect } | null {
    for (const element of rows) {
      const key = element.dataset.chatMotionKey;

      if (key === undefined) continue;
      const rect = element.getBoundingClientRect();

      if (rect.height === 0) continue;
      const top = rect.top - originTop;

      if (top + rect.height <= viewTop + 0.5) continue;

      if (top >= viewBottom) return null;

      return { key, top, rect };
    }

    return null;
  }

  render() {
    const {
      scopeKey: _scopeKey,
      motionOrder: _motionOrder,
      orderFrozen: _orderFrozen,
      ...props
    } = this.props;

    return <div {...props} ref={this.root} style={{ overflowAnchor: "none", ...props.style }} />;
  }
}
