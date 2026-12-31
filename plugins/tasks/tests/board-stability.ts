export interface BoardFixture {
  card: string;
  neighbor: string;
  title: string;
  lane: string;
  from: string;
  to: string;
  loading: string;
  ready(): Promise<void>;
  move(): void;
  refresh(confirmed: boolean): Promise<void>;
  settle(ok: boolean): Promise<void>;
  unmount(): void;
}

export function holdBoardWrite() {
  let release!: (ok: boolean) => void;

  const pending = new Promise<boolean>((resolve) => {
    release = resolve;
  });

  return { pending, release };
}

type Mount = (onCommit: () => void, browser: boolean) => BoardFixture;

function one(selector: string) {
  const nodes = document.querySelectorAll<HTMLElement>(selector);

  if (nodes.length !== 1)
    throw new Error(`${selector}: expected one copy, found ${nodes.length}`);
  const node = nodes[0]!;

  if (node.closest('[hidden], [inert], [aria-hidden="true"]'))
    throw new Error(`hidden card ${selector}`);

  return node;
}

function visibleBox(node: HTMLElement, baseline?: DOMRect) {
  const box = node.getBoundingClientRect();

  const hit = document.elementFromPoint(
    box.x + box.width / 2,
    box.y + box.height / 2,
  );

  if (
    !node.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    }) ||
    !box.width ||
    !box.height ||
    !node.contains(hit)
  )
    throw new Error(
      `hidden or covered card ${node.getAttribute("aria-label")}`,
    );

  for (
    let current: HTMLElement | null = node;
    current;
    current = current.parentElement
  ) {
    if (Number(getComputedStyle(current).opacity) < 1)
      throw new Error("card opacity dropped");
  }

  if (baseline) {
    for (const key of ["x", "y", "width", "height"] as const) {
      if (Math.abs(box[key] - baseline[key]) > 0.5)
        throw new Error(
          `card ${key} moved from ${baseline[key]} to ${box[key]}`,
        );
    }
  }

  return box;
}

function scrollAnchor(node: HTMLElement) {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (
      parent.scrollHeight <= parent.clientHeight ||
      getComputedStyle(parent).overflowY !== "auto"
    )
      continue;
    parent.scrollTop = 24;

    if (parent.scrollTop > 0) return { node: parent, top: parent.scrollTop };
  }

  throw new Error("Fixture needs a scrollable lane");
}

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Observe the loaded board through a real drop, stale read, write result and final read. */
export async function checkBoardMove(
  mount: Mount,
  ok: boolean,
  browser = false,
) {
  let phase = "loading";
  let commits = 0;
  let frames = 0;
  let failure: Error | undefined;
  let frame: number | undefined;
  let focus: HTMLElement;
  let scroll: ReturnType<typeof scrollAnchor> | undefined;
  let neighborBox: DOMRect | undefined;
  let cardBox: DOMRect | undefined;
  let expected: string;
  let destination: string | undefined;

  const board = mount(() => {
    if (phase !== "loading") record(`commit ${++commits}`);
  }, browser);

  function record(source: string, layout = false) {
    if (failure) return;

    try {
      if (document.querySelector(board.loading))
        throw new Error("loading placeholder");
      const neighbor = one(board.neighbor);

      if (neighbor !== focus || document.activeElement !== focus)
        throw new Error("lost neighbor focus");

      if (
        scroll &&
        (!scroll.node.isConnected || scroll.node.scrollTop !== scroll.top)
      )
        throw new Error("lane scroll changed");

      // INVARIANT: Only a live pointer drag may also have an unowned preview outside the lanes.
      const dragging = phase === "drop" && destination !== undefined;
      const card = one(dragging ? `[${board.lane}] ${board.card}` : board.card);

      if (!card.textContent?.includes(board.title))
        throw new Error("card title changed");
      const lane = card.closest(`[${board.lane}]`)?.getAttribute(board.lane);

      if (destination && lane === destination) {
        if (dragging) one(board.card);
        expected = destination;
        destination = undefined;
        cardBox = undefined;
      }

      if (lane !== expected)
        throw new Error(`expected ${expected}, saw ${lane}`);

      if (layout) {
        neighborBox = visibleBox(neighbor, neighborBox);
        cardBox = visibleBox(card, cardBox);
      }
    } catch (error) {
      failure = new Error(
        `${board.title} (${phase}, ${source}): ${String(error)}`,
      );
    }
  }

  function sample() {
    record(`frame ${++frames}`, true);
    frame = requestAnimationFrame(sample);
  }

  async function checkpoint(ms = 0) {
    if (browser) {
      const start = performance.now();

      do {
        await nextFrame();
      } while (!failure && performance.now() - start < ms);
    }

    record("checkpoint", browser);

    if (failure) throw failure;

    if (destination) throw new Error(`${phase} did not reach ${destination}`);
  }

  try {
    await board.ready();

    if (browser) {
      await document.fonts.ready;
      await nextFrame();
    }

    focus = one(board.neighbor);
    focus.focus({ preventScroll: true });

    if (browser) scroll = scrollAnchor(focus);
    expected = board.from;
    phase = "before drop";

    if (browser) frame = requestAnimationFrame(sample);
    await checkpoint();

    phase = "drop";
    destination = board.to;
    board.move();
    await checkpoint();

    if (!commits) throw new Error("No board drop commits observed");

    phase = "stale refresh while saving";
    await board.refresh(false);
    await checkpoint(250);
    phase = ok ? "confirmation" : "rollback";

    if (!ok) destination = board.from;
    await board.settle(ok);
    await checkpoint();
    phase = "reconciliation";
    await board.refresh(ok);
    await checkpoint(350);
  } finally {
    if (frame !== undefined) cancelAnimationFrame(frame);
    board.unmount();
  }
}
