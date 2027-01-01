import { describeBlockedPoint } from "./interaction.js";

/** The same identity must have exactly one label throughout the transition. */
export interface StableTransitionTarget {
  name: string;
  elements(): ArrayLike<HTMLElement>;
  from: string;
  to: string;
}

export interface StableTransitionOptions {
  targets: readonly StableTransitionTarget[];
  forbiddenStates?: Record<string, () => boolean>;
  /** Connect the callback to React Profiler.onRender before the first commit. */
  mount(onCommit: () => void): () => void;
  /** Deliver the held update and flush it (e.g. with act). */
  during(): Promise<void>;
  /** Real browser only. Track visibility and position across the update. */
  browser?: {
    focus?: () => HTMLElement | null;
    holdMs: number;
    settleMs: number;
  };
}

function checkLayout(element: HTMLElement, baseline?: DOMRect) {
  const box = element.getBoundingClientRect();

  if (
    !element.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    }) ||
    box.width <= 0 ||
    box.height <= 0
  )
    throw new Error("hidden or zero size");

  for (
    let parent: HTMLElement | null = element;
    parent;
    parent = parent.parentElement
  ) {
    if (Number(getComputedStyle(parent).opacity) < 1)
      throw new Error("opacity dropped");
  }

  // INVARIANT: Check inside the edges too. A non-empty rect can still be clipped or covered.
  if (
    element.scrollWidth > element.clientWidth + 1 ||
    element.scrollHeight > element.clientHeight + 1
  )
    throw new Error("label overflow");

  const points = [
    [box.left + 1, box.top + 1],
    [box.left + 1, box.bottom - 1],
    [box.right - 1, box.top + 1],
    [box.right - 1, box.bottom - 1],
    [box.left + box.width / 2, box.top + box.height / 2],
  ] as const;

  for (const [x, y] of points) {
    if (!element.contains(document.elementFromPoint(x, y)))
      throw new Error(
        "clipped or covered " +
          JSON.stringify(describeBlockedPoint(element, x, y)),
      );
  }

  // INVARIANT: The text may change width when renamed. Its anchor and line height must stay put.
  if (baseline) {
    for (const key of ["x", "y", "height"] as const) {
      if (Math.abs(box[key] - baseline[key]) > 0.5)
        throw new Error(`${key} moved from ${baseline[key]} to ${box[key]}`);
    }
  }

  return box;
}

/**
 * Check every React commit and optionally every animation frame. Keep the first
 * violation even if a later commit recovers before the update promise resolves.
 */
export async function assertStableTransition({
  targets,
  forbiddenStates = {},
  mount,
  during,
  browser,
}: StableTransitionOptions): Promise<void> {
  if (!targets.length)
    throw new Error("Expected at least one transition target");

  const states = targets.map((target) => ({
    ...target,
    reached: false,
    box: undefined as DOMRect | undefined,
  }));

  let phase = "cached";
  let commits = 0;
  let frames = 0;
  let failure: Error | undefined;
  let focus: HTMLElement | undefined;

  function record(source: string, layout = false) {
    if (failure) return;
    let subject = "surface";

    try {
      for (const [name, active] of Object.entries(forbiddenStates)) {
        if (active()) throw new Error(`forbidden state: ${name}`);
      }

      if (focus && document.activeElement !== focus)
        throw new Error("lost focus");

      for (const state of states) {
        subject = state.name;
        const nodes = state.elements();

        if (nodes.length !== 1)
          throw new Error(`expected one copy, found ${nodes.length}`);
        const element = nodes[0]!;

        if (element.closest('[hidden], [inert], [aria-hidden="true"]'))
          throw new Error("hidden ancestor");
        const label = element.textContent;

        if (phase !== "cached" && label === state.to) state.reached = true;

        const expected =
          state.reached || phase === "final" ? state.to : state.from;

        if (label !== expected)
          throw new Error(`expected "${expected}", saw "${label}"`);

        if (layout) {
          const box = checkLayout(element, state.box);
          state.box ??= box;
        }
      }
    } catch (error) {
      failure = new Error(`${subject} (${phase}, ${source}): ${String(error)}`);
    }
  }

  const unmount = mount(() => record(`commit ${++commits}`));
  let frameId: number | undefined;

  function sampleFrame() {
    record(`frame ${++frames}`, true);
    frameId = requestAnimationFrame(sampleFrame);
  }

  const observeFor = async (ms: number) => {
    const start = performance.now();

    do {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    } while (performance.now() - start < ms);
  };

  try {
    if (failure) throw failure;

    if (!commits) throw new Error("Missing initial React commit");

    if (browser) {
      focus = browser.focus?.() ?? undefined;

      if (browser.focus && !focus) throw new Error("Missing focus target");
      focus?.focus();
      frameId = requestAnimationFrame(sampleFrame);
      await observeFor(browser.holdMs);
    }

    if (failure) throw failure;
    phase = "refresh";
    await during();

    if (browser) await observeFor(browser.settleMs);
    phase = "final";
    record("completion", !!browser);

    if (failure) throw failure;
  } finally {
    if (frameId !== undefined) cancelAnimationFrame(frameId);
    unmount();
  }
}
