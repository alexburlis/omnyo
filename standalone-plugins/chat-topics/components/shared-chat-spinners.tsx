import { useLayoutEffect, useRef } from "react";

const TILE = 12;

const COUNT = 256;

const TURN = 1720 / 0.9;

const COLUMNS = 32;

const BANDS = COUNT / COLUMNS;

const SAMPLE_STEPS = 48;

let frames: Keyframe[] | undefined;

function steps() {
  return (frames ??= Array.from({ length: SAMPLE_STEPS + 1 }, (_, step) => {
    const i = Math.floor((step * COUNT) / SAMPLE_STEPS) % COUNT;

    return {
      transform: `translate3d(${-(i % COLUMNS) * TILE}px, ${(-Math.floor(i / COLUMNS) * 100) / BANDS}%, 0)`,
      easing: "steps(1, end)",
    };
  }));
}

const ELIGIBLE =
  ".ct-row[data-working] > a > .ct-dot[data-dot='run']:not([data-agents], [data-ct-offscreen]) > .ct-dot-ring.omnyo-spinner";

const MOTION =
  "(resolution: 2dppx) and (prefers-reduced-motion: no-preference) and (forced-colors: none)";

function filmUrl(list: HTMLElement) {
  const style = getComputedStyle(list);
  const theme = style.colorScheme;

  if (theme !== "dark" && theme !== "light") return null;
  const property = style.getPropertyValue("--omnyo-chat-spinner-2x-" + theme);
  const path = /^url\(["']?([^"')]+)["']?\)$/.exec(property.trim())?.[1];

  if (!path) return null;
  const url = URL.parse(path, list.ownerDocument.baseURI);

  return url?.origin === list.ownerDocument.location.origin ? url.href : null;
}

function inspectRing(
  ring: HTMLElement,
  origin: DOMRect,
  epoch: number | undefined,
  top: number,
  bottom: number,
) {
  const row = ring.closest<HTMLElement>(".ct-row");
  const dot = ring.parentElement;

  if (!row || !dot || row.matches(":hover, :focus-within") || ring.hasAttribute("data-boost"))
    return null;

  const box = dot.getBoundingClientRect();
  const bounds = row.getBoundingClientRect();
  const style = getComputedStyle(row);
  const x = box.left + box.width / 2 - TILE / 2 - origin.left;
  const y = box.top + box.height / 2 - TILE / 2 - origin.top;

  if (
    box.width !== 16 ||
    box.height !== 16 ||
    ring.offsetWidth !== 10 ||
    ring.offsetHeight !== 10 ||
    bounds.right - box.left !== 20 ||
    box.top + 8 !== bounds.top + bounds.height / 2 ||
    style.backgroundImage !== "none" ||
    style.opacity !== "0.6" ||
    style.visibility !== "visible" ||
    !Number.isInteger(2 * x) ||
    !Number.isInteger(2 * y) ||
    box.top < top ||
    box.bottom > bottom
  )
    return null;

  if (epoch !== undefined) return { ring, row, x, y, color: style.backgroundColor, epoch };

  const animations = ring.getAnimations({ subtree: true });

  const turn = animations.find(
    (a) => a instanceof CSSAnimation && a.animationName === "omnyo-spinner-turn",
  );

  if (
    !turn ||
    turn.startTime === null ||
    animations.length !== 3 ||
    animations.some((a) => a.playState !== "running" || a.playbackRate !== 1)
  )
    return null;

  return { ring, row, x, y, color: style.backgroundColor, epoch: Number(turn.startTime) };
}

type Cell = NonNullable<ReturnType<typeof inspectRing>>;

function connect(viewport: HTMLDivElement, list: HTMLElement, shell: HTMLElement) {
  const doc = list.ownerDocument;
  const motion = window.matchMedia(MOTION);
  const image = new Image();

  let disposed = false;
  let waiting: Promise<Animation> | undefined;
  let scrolling = false;
  let scheduled = 0;
  const members = new Map<HTMLElement, Cell>();

  function clear() {
    if (!members.size) return;

    const now = Number(doc.timeline.currentTime);

    for (const { row } of members.values()) {
      row.removeAttribute("data-shared-spinner");
      resize.unobserve(row);
    }

    for (const [ring, { epoch }] of members) {
      if (!ring.isConnected) continue;

      for (const a of ring.getAnimations({ subtree: true })) {
        if (a instanceof CSSAnimation && a.animationName.startsWith("omnyo-spinner-"))
          a.currentTime = now - epoch;
      }
    }

    members.clear();

    for (const animation of viewport.getAnimations({ subtree: true })) animation.cancel();
    viewport.replaceChildren();
    viewport.hidden = true;
  }

  function paint() {
    scheduled = 0;

    if (
      scrolling ||
      !motion.matches ||
      list.closest(
        "[inert],[data-vaul-drawer-direction],[data-sidebar-state='collapsed'],[data-collapsible='offcanvas']",
      ) ||
      doc.hidden
    )
      return clear();

    const rings = list.querySelectorAll<HTMLElement>(ELIGIBLE);

    if (rings.length < 2) return clear();

    const origin = shell.getBoundingClientRect();
    const clip = list.getBoundingClientRect();

    const top =
      clip.top + (list.querySelector(".ct-toolbar")?.getBoundingClientRect().height ?? 0) + 20;

    const bottom = clip.bottom - 20;
    const rows: Cell[] = [];

    for (const ring of Array.from(rings)) {
      const row = inspectRing(ring, origin, members.get(ring)?.epoch, top, bottom);

      if (!row && !waiting) {
        const pending = ring.getAnimations({ subtree: true }).find((a) => a.pending);

        if (pending) {
          waiting = pending.ready;
          void waiting.then(recheck, recheck);
        }
      }

      if (row !== null) rows.push(row);
    }

    rows.sort((a, b) => a.y - b.y);
    const byX = new Map<number, Cell[]>();

    for (const row of rows) {
      let group = byX.get(row.x);

      if (!group) {
        group = [];
        byX.set(row.x, group);
      }

      if (group.length === 0 || row.y >= group[group.length - 1].y + TILE) {
        group.push(row);
      }
    }

    let aligned: Cell[] = [];

    for (const group of byX.values()) {
      if (group.length > aligned.length) aligned = group;
    }

    if (aligned.length < 2) return clear();
    const first = aligned[0];
    const last = aligned[aligned.length - 1];

    const source = filmUrl(list);

    if (!source) return clear();

    if (image.src !== source) {
      image.src = source;

      return clear();
    }

    if (
      !image.complete ||
      image.naturalWidth !== COUNT * TILE * 2 ||
      image.naturalHeight !== TILE * 2
    )
      return clear();

    if (
      members.size === aligned.length &&
      aligned.every(({ ring, row, x, y, color }) => {
        const previous = members.get(ring);

        return (
          previous?.row === row && previous.x === x && previous.y === y && previous.color === color
        );
      })
    )
      return;

    clear();
    const track = doc.createElement("div");
    track.className = "ct-spinner-track";
    track.style.setProperty("--ct-film", 'url("' + image.src + '")');
    viewport.style.left = first.x + "px";
    viewport.style.top = first.y + "px";
    const height = last.y - first.y + TILE;
    viewport.style.height = height + "px";
    track.style.width = COLUMNS * TILE + "px";
    track.style.height = BANDS * 100 + "%";

    for (let band = 0; band < BANDS; band++) {
      for (const cell of aligned) {
        const offset = Math.round(((cell.epoch - first.epoch) * COUNT) / TURN) - band * COLUMNS;
        const strip = doc.createElement("span");
        strip.style.top = cell.y - first.y + height * band + "px";
        strip.style.backgroundColor = cell.color;
        strip.style.backgroundPositionX = (offset % COUNT) * TILE + "px";
        track.append(strip);
      }
    }

    for (const cell of aligned) {
      cell.row.setAttribute(
        "data-shared-spinner",
        cell.color === "rgba(0, 0, 0, 0)" ? "clear" : "fill",
      );
      resize.observe(cell.row);
      members.set(cell.ring, cell);
    }

    viewport.hidden = false;
    viewport.append(track);
    track.animate(steps(), { duration: TURN, iterations: Infinity }).startTime = first.epoch;
  }

  function recheck() {
    waiting = undefined;

    if (!disposed) schedule();
  }

  function onScroll() {
    scrolling = true;
    clear();
  }

  function onScrollEnd() {
    scrolling = false;
    schedule();
  }

  function schedule() {
    if (disposed || scheduled || !motion.matches || doc.hidden) return;
    scheduled = requestAnimationFrame(paint);
  }

  function syncMotion() {
    if (motion.matches && !doc.hidden) return schedule();

    // Hidden documents can suspend animation frames before the next paint.
    cancelAnimationFrame(scheduled);
    scheduled = 0;
    clear();
  }

  const resize = new ResizeObserver(schedule);
  resize.observe(list);
  resize.observe(shell);
  list.addEventListener("scroll", onScroll, { passive: true });
  list.addEventListener("scrollend", onScrollEnd);

  const mutation = new MutationObserver(schedule);

  mutation.observe(list, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "class",
      "style",
      "data-boost",
      "data-agents",
      "data-ct-offscreen",
      "data-working",
      "data-dot",
      "data-chat-selected",
    ],
  });
  mutation.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-window-focused"],
  });
  const panel = list.closest("[data-sidebar=panel]");
  const sidebar = panel?.closest("[data-collapsible]");

  if (sidebar)
    mutation.observe(sidebar, { attributes: true, attributeFilter: ["data-collapsible"] });

  if (panel)
    mutation.observe(panel, {
      attributes: true,
      attributeFilter: ["inert", "data-sidebar-state", "data-state"],
    });

  const events = [
    "pointerover",
    "pointerout",
    "focusin",
    "focusout",
    "animationstart",
    "transitionend",
  ];

  function changed(e: Event) {
    if (e.target instanceof Element && e.target.closest(".ct-row[data-working]")) schedule();
  }

  for (const name of events) list.addEventListener(name, changed);
  motion.addEventListener("change", syncMotion);
  doc.addEventListener("visibilitychange", syncMotion);
  image.onload = schedule;
  schedule();

  return () => {
    disposed = true;
    mutation.disconnect();
    list.removeEventListener("scroll", onScroll);
    list.removeEventListener("scrollend", onScrollEnd);
    resize.disconnect();

    for (const name of events) list.removeEventListener(name, changed);
    motion.removeEventListener("change", syncMotion);
    doc.removeEventListener("visibilitychange", syncMotion);
    image.onload = null;
    cancelAnimationFrame(scheduled);
    clear();
  };
}

export function SharedChatSpinners() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = ref.current;
    const shell = viewport?.parentElement;
    const list = shell?.querySelector<HTMLElement>(".ct-list");

    if (
      viewport &&
      shell &&
      list &&
      "onscrollend" in list &&
      "animate" in viewport &&
      "parse" in URL &&
      "CSSAnimation" in window &&
      CSS.supports("mask-composite", "exclude")
    )
      return connect(viewport, list, shell);
  }, []);

  return <div ref={ref} className="ct-spinner-strip" aria-hidden hidden />;
}
