import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type Dispatch,
  type Ref,
  type SetStateAction,
} from "react";

type Entry<T> = { readEntry(): T | null; write(value: T): void };

export type ReadingPosition = {
  top: number;
  offset: number;
  focus: boolean;
  candidates: string[];
  groups: string[];
};

export function isReadingPosition(value: unknown): value is ReadingPosition {
  if (!value || typeof value !== "object") return false;
  const saved = value as Partial<ReadingPosition>;

  return (
    Number.isFinite(saved.top) &&
    Number.isFinite(saved.offset) &&
    typeof saved.focus === "boolean" &&
    Array.isArray(saved.candidates) &&
    saved.candidates.every((id) => typeof id === "string") &&
    Array.isArray(saved.groups) &&
    saved.groups.every((group) => typeof group === "string")
  );
}

export const CollectionHistory = createContext<
  (<T>(name: string, valid: (value: unknown) => value is T) => Entry<T>) | null
>(null);

/** Restore controls before measuring rows. Never carry the previous route's filters into a new entry. */
export function useListPreference<T>(
  entry: Entry<T>,
  initial: T | (() => T),
): [T, Dispatch<SetStateAction<T>>] {
  const load = () => ({
    entry,
    value:
      entry.readEntry() ??
      (typeof initial === "function" ? (initial as () => T)() : initial),
  });

  const [state, update] = useState(load);

  if (state.entry !== entry) update(load());
  useLayoutEffect(() => {
    state.entry.write(state.value);
  }, [state]);

  const set = useCallback(
    (action: SetStateAction<T>) =>
      update((old) => ({
        entry: old.entry,
        value:
          typeof action === "function"
            ? (action as (previous: T) => T)(old.value)
            : action,
      })),
    [],
  );

  return [state.value, set];
}

export function useCollectionPreference<T>(
  name: string,
  initial: T,
  valid: (value: unknown) => value is T,
) {
  const history = useContext(CollectionHistory);
  const check = useRef(valid);
  check.current = valid;

  const slot = useMemo(
    () =>
      history?.<T>("preference:" + name, (value): value is T =>
        check.current(value),
      ) ?? { readEntry: () => null, write: () => {} },
    [history, name],
  );

  return useListPreference<T>(slot, initial);
}

const selector = "[data-reading-row]";

const rowId = (row: HTMLElement) => row.dataset.readingRow!;

const groupId = (row: HTMLElement) =>
  row.closest<HTMLElement>("[data-reading-group]")?.dataset.readingGroup ?? "";

function snapshot(
  root: HTMLElement,
  rows: HTMLElement[],
  preferred?: HTMLElement | null,
): ReadingPosition {
  const top = root.scrollTop;
  const bounds = root.getBoundingClientRect();
  const active = root.ownerDocument.activeElement;

  const anchor =
    preferred ??
    (top > 0
      ? rows.find((row) => {
          const rect = row.getBoundingClientRect();

          return rect.bottom > bounds.top && rect.top < bounds.bottom;
        })
      : undefined);

  const empty = { top, offset: 0, focus: false, candidates: [], groups: [] };

  if (!anchor || !rows.includes(anchor)) return empty;
  const group = groupId(anchor);
  const siblings = rows.filter((row) => groupId(row) === group);
  const at = siblings.indexOf(anchor);
  const groups = [...new Set(rows.map(groupId))];
  const index = groups.indexOf(group);

  return {
    top,
    offset: anchor.getBoundingClientRect().top - bounds.top,
    focus: anchor.contains(active),
    candidates: [
      ...siblings.slice(at, at + 48),
      ...siblings.slice(Math.max(0, at - 16), at).reverse(),
    ].map(rowId),
    groups: [...groups.slice(index), ...groups.slice(0, index).reverse()].slice(
      0,
      64,
    ),
  };
}

function resolve(rows: HTMLElement[], saved: ReadingPosition) {
  const group = saved.groups[0];
  const same = rows.filter((row) => groupId(row) === group);
  const available = new Map(same.map((row) => [rowId(row), row]));

  for (const candidate of saved.candidates) {
    const row = available.get(candidate);

    if (row) return row;
  }

  for (const next of saved.groups) {
    const row = rows.find(
      (item) => groupId(item) === next && rowId(item) !== saved.candidates[0],
    );

    if (row) return row;
  }

  return undefined;
}

export function followReadingPosition(
  root: HTMLElement,
  entry: Entry<ReadingPosition>,
) {
  const rows = () =>
    Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
      (row) =>
        row.closest("[data-reading-list]") === root &&
        row.getClientRects().length > 0,
    );

  let pending = entry.readEntry();
  let current: ReadingPosition | undefined;
  let frame = 0;
  let selected: HTMLElement | null = null;
  let closed = false;
  let lastTop = root.scrollTop;

  const capture = () => {
    frame = 0;

    if (closed || pending || root.hasAttribute("data-reading-pending")) return;
    const items = rows();

    if (selected && !items.includes(selected)) selected = null;
    current = snapshot(root, items, selected);
    lastTop = root.scrollTop;
  };

  function restore() {
    if (
      closed ||
      !root.clientHeight ||
      root.hasAttribute("data-reading-pending")
    )
      return;
    const saved = pending ?? current;

    if (saved && !frame) {
      const items = rows();

      if (saved.candidates.length && !items.length) return;
      const row = resolve(items, saved);

      if (row) {
        if (pending || selected) selected = row;

        const top =
          row.getBoundingClientRect().top - root.getBoundingClientRect().top;

        const delta = top - saved.offset;

        if (Math.abs(delta) > 0.5) root.scrollTop += delta;

        if (
          pending &&
          saved.focus &&
          root.ownerDocument.activeElement === root.ownerDocument.body
        ) {
          const focusable = 'a[href],button:not(:disabled),[tabindex="0"]';
          (row.matches(focusable)
            ? row
            : row.querySelector<HTMLElement>(focusable)
          )?.focus({ preventScroll: true });
        }
      } else if (pending) root.scrollTop = saved.top;
      pending = null;
    }

    if (!frame) capture();
  }

  function cancel() {
    pending = null;
    selected = null;
    current = undefined;

    if (!frame) frame = requestAnimationFrame(capture);
  }

  function onScroll() {
    if (
      root.scrollTop !== lastTop &&
      !root.hasAttribute("data-reading-pending")
    )
      cancel();
  }

  function onKey(event: KeyboardEvent) {
    if (
      [
        "ArrowUp",
        "ArrowDown",
        "PageDown",
        "PageUp",
        "Home",
        "End",
        " ",
      ].includes(event.key)
    )
      cancel();

    if (event.key === "Enter") remember(event);
  }

  function remember(event: Event) {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>(selector);

    if (!row || row.closest("[data-reading-list]") !== root) return;
    current = snapshot(root, rows(), row);
    pending = null;
    selected = row;

    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    lastTop = root.scrollTop;
  }

  function save() {
    if (frame && !pending && root.clientHeight) capture();

    if (current && !pending) entry.write(current);
  }

  const changes = new MutationObserver(restore);
  changes.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-reading-pending",
      "data-reading-group",
      "data-reading-row",
      "hidden",
    ],
  });

  const sizes =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);

  sizes?.observe(root);

  if (root.firstElementChild) sizes?.observe(root.firstElementChild);
  root.addEventListener("scroll", onScroll);
  root.addEventListener("wheel", cancel, { passive: true });
  root.addEventListener("touchstart", cancel, { passive: true });
  root.addEventListener("pointerdown", cancel, true);
  root.addEventListener("keydown", onKey, true);
  root.addEventListener("click", remember, true);
  window.addEventListener("pagehide", save);
  restore();

  return () => {
    if (frame) cancelAnimationFrame(frame);
    save();
    closed = true;
    changes.disconnect();
    sizes?.disconnect();
    root.removeEventListener("scroll", onScroll);
    root.removeEventListener("wheel", cancel);
    root.removeEventListener("touchstart", cancel);
    root.removeEventListener("pointerdown", cancel, true);
    root.removeEventListener("keydown", onKey, true);
    root.removeEventListener("click", remember, true);
    window.removeEventListener("pagehide", save);
  };
}

export function useReadingViewport(
  name: string,
  position?: Entry<ReadingPosition> | null,
  forwarded?: Ref<HTMLDivElement>,
) {
  const history = useContext(CollectionHistory);
  const ref = useRef<HTMLDivElement | null>(null);

  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      ref.current = node;

      if (typeof forwarded === "function") return forwarded(node);

      if (forwarded) forwarded.current = node;
    },
    [forwarded],
  );

  useLayoutEffect(() => {
    const root = ref.current;

    const slot =
      position === undefined ? history?.(name, isReadingPosition) : position;

    if (root && position !== null)
      return followReadingPosition(
        root,
        slot ?? { readEntry: () => null, write: () => {} },
      );
  }, [history, name, position]);

  return attach;
}

export function ReadingList({
  name,
  position,
  pending,
  ...props
}: ComponentPropsWithoutRef<"div"> & {
  name: string;
  position?: Entry<ReadingPosition> | null;
  pending?: boolean;
}) {
  const ref = useReadingViewport(name, position);

  return (
    <div
      {...props}
      ref={ref}
      data-reading-list={name}
      data-reading-pending={pending || undefined}
    />
  );
}
