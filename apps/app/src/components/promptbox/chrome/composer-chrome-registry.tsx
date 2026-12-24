import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type ComposerDrawerGroup = "live" | "waits" | "notices";

export interface ComposerErrorEntry {
  id: string;
  priority: number;
  tone: "error" | "warning";
  heading: string;
  version?: string | number;
  renderPrimary: () => ReactNode;
  renderCompactRow: () => ReactNode;
}

export type ComposerStripCategory =
  | "mode"
  | "action"
  | "live"
  | "wait"
  | "notice";

export interface ComposerStripRenderContext {
  drawerOpen: boolean;
  activeDrawer: ComposerDrawerGroup | null;
  toggleDrawer: (group?: ComposerDrawerGroup) => void;
}

export interface ComposerStripEntry {
  id: string;
  category: ComposerStripCategory;
  priority: number;
  drawerGroup?: ComposerDrawerGroup;
  tone?: "neutral" | "active" | "warning" | "error" | "mode";
  badgeCount?: number;
  version?: string | number;
  renderStrip: (ctx: ComposerStripRenderContext) => ReactNode;
  renderDrawerSection?: () => ReactNode;
}

interface StoredRecord<T> {
  entryRef: { current: T };
  metaKey: string;
  order: number;
}

function errorMetaKey(entry: ComposerErrorEntry): string {
  return `${entry.id}\0${entry.priority}\0${entry.tone}\0${entry.heading}\0${entry.version ?? ""}`;
}

function stripMetaKey(entry: ComposerStripEntry): string {
  return `${entry.id}\0${entry.category}\0${entry.priority}\0${entry.drawerGroup ?? ""}\0${entry.tone ?? ""}\0${entry.badgeCount ?? ""}\0${entry.version ?? ""}`;
}

function sortByPriorityAndOrder<T extends { priority: number }>(
  records: Iterable<StoredRecord<T>>,
): StoredRecord<T>[] {
  return [...records].sort((left, right) => {
    const priorityDiff =
      left.entryRef.current.priority - right.entryRef.current.priority;

    return priorityDiff !== 0 ? priorityDiff : left.order - right.order;
  });
}

const EMPTY_ERRORS: readonly ComposerErrorEntry[] = [];

const EMPTY_STRIP_ITEMS: readonly ComposerStripEntry[] = [];

export class ComposerChromeRegistry {
  private readonly errors = new Map<string, StoredRecord<ComposerErrorEntry>>();
  private readonly stripItems = new Map<
    string,
    StoredRecord<ComposerStripEntry>
  >();
  private readonly listeners = new Set<() => void>();
  private nextOrder = 0;
  private errorsSnapshot: readonly ComposerErrorEntry[] = EMPTY_ERRORS;
  private stripSnapshot: readonly ComposerStripEntry[] = EMPTY_STRIP_ITEMS;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  getErrors = (): readonly ComposerErrorEntry[] => this.errorsSnapshot;

  getStripItems = (): readonly ComposerStripEntry[] => this.stripSnapshot;

  setError(entry: ComposerErrorEntry): void {
    const existing = this.errors.get(entry.id);
    const metaKey = errorMetaKey(entry);

    if (existing) {
      existing.entryRef.current = entry;

      if (existing.metaKey === metaKey) {
        return;
      }

      existing.metaKey = metaKey;
    } else {
      this.errors.set(entry.id, {
        entryRef: { current: entry },
        metaKey,
        order: this.nextOrder++,
      });
    }

    this.rebuildErrorsSnapshot();
    this.emit();
  }

  deleteError(id: string): void {
    if (!this.errors.delete(id)) return;
    this.rebuildErrorsSnapshot();
    this.emit();
  }

  setStripItem(entry: ComposerStripEntry): void {
    const existing = this.stripItems.get(entry.id);
    const metaKey = stripMetaKey(entry);

    if (existing) {
      existing.entryRef.current = entry;

      if (existing.metaKey === metaKey) {
        return;
      }

      existing.metaKey = metaKey;
    } else {
      this.stripItems.set(entry.id, {
        entryRef: { current: entry },
        metaKey,
        order: this.nextOrder++,
      });
    }

    this.rebuildStripSnapshot();
    this.emit();
  }

  deleteStripItem(id: string): void {
    if (!this.stripItems.delete(id)) return;
    this.rebuildStripSnapshot();
    this.emit();
  }

  private rebuildErrorsSnapshot(): void {
    if (this.errors.size === 0) {
      this.errorsSnapshot = EMPTY_ERRORS;

      return;
    }

    this.errorsSnapshot = sortByPriorityAndOrder(this.errors.values()).map(
      (record) => record.entryRef.current,
    );
  }

  private rebuildStripSnapshot(): void {
    if (this.stripItems.size === 0) {
      this.stripSnapshot = EMPTY_STRIP_ITEMS;

      return;
    }

    this.stripSnapshot = sortByPriorityAndOrder(this.stripItems.values()).map(
      (record) => record.entryRef.current,
    );
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

const ComposerChromeContext = createContext<ComposerChromeRegistry | null>(
  null,
);

export function ComposerChromeProvider({
  children,
  enabled = true,
}: {
  children: ReactNode;
  enabled?: boolean;
}) {
  const [registry] = useState(() => new ComposerChromeRegistry());

  const value = useMemo(() => (enabled ? registry : null), [enabled, registry]);

  return (
    <ComposerChromeContext.Provider value={value}>
      {children}
    </ComposerChromeContext.Provider>
  );
}

export function useComposerChromeRegistry(): ComposerChromeRegistry | null {
  return useContext(ComposerChromeContext);
}

export function useComposerErrors(): readonly ComposerErrorEntry[] {
  const registry = useComposerChromeRegistry();

  return useSyncExternalStore(
    registry?.subscribe ?? (() => () => {}),
    registry?.getErrors ?? (() => EMPTY_ERRORS),
    () => EMPTY_ERRORS,
  );
}

export function useComposerStripItems(): readonly ComposerStripEntry[] {
  const registry = useComposerChromeRegistry();

  return useSyncExternalStore(
    registry?.subscribe ?? (() => () => {}),
    registry?.getStripItems ?? (() => EMPTY_STRIP_ITEMS),
    () => EMPTY_STRIP_ITEMS,
  );
}

export function useRegisterComposerError(
  entry: ComposerErrorEntry | null,
): boolean {
  const registry = useComposerChromeRegistry();
  const lastIdRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!registry) return;

    const prevId = lastIdRef.current;

    if (entry === null) {
      if (prevId !== null) {
        registry.deleteError(prevId);
        lastIdRef.current = null;
      }

      return;
    }

    if (prevId !== null && prevId !== entry.id) {
      registry.deleteError(prevId);
    }

    registry.setError(entry);
    lastIdRef.current = entry.id;
  }, [registry, entry]);

  useEffect(() => {
    return () => {
      const id = lastIdRef.current;

      if (registry && id !== null) {
        registry.deleteError(id);
        lastIdRef.current = null;
      }
    };
  }, [registry]);

  return registry !== null;
}

export function useRegisterComposerStripItem(
  entry: ComposerStripEntry | null,
): boolean {
  const registry = useComposerChromeRegistry();
  const lastIdRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!registry) return;

    const prevId = lastIdRef.current;

    if (entry === null) {
      if (prevId !== null) {
        registry.deleteStripItem(prevId);
        lastIdRef.current = null;
      }

      return;
    }

    if (prevId !== null && prevId !== entry.id) {
      registry.deleteStripItem(prevId);
    }

    registry.setStripItem(entry);
    lastIdRef.current = entry.id;
  }, [registry, entry]);

  useEffect(() => {
    return () => {
      const id = lastIdRef.current;

      if (registry && id !== null) {
        registry.deleteStripItem(id);
        lastIdRef.current = null;
      }
    };
  }, [registry]);

  return registry !== null;
}
