import fs from "node:fs/promises";
import path from "node:path";
import { isPathWithinDirectory } from "@omnyo/process-utils";
import { ExpectedCommandDispatchError } from "../command-errors.js";

const DISCOVERY_RETRY_BACKOFF_MS = [150, 400] as const;

const INVALIDATION_SETTLE_DEBOUNCE_MS = 300;

const MAX_INVALIDATION_SETTLE_MS = 1_500;

type Observe = (filePath: string, shallow?: boolean) => Promise<void>;

export interface CatalogWatch {
  rootPath: string;
  ignoredPaths: string[];
  shallow?: boolean;
  targets: { path: string; shallow: boolean; symbolicLink?: boolean }[];
}

export interface CatalogSnapshot<T> {
  value: T;
  watches: CatalogWatch[];
}

export interface CatalogObservationOptions {
  mode: "observation-only";
}

export interface CatalogCacheScope {
  cwd: string | null;
  providerId: string;
}

export function catalogWatchTouches(
  target: CatalogWatch["targets"][number],
  changedPath: string,
): boolean {
  return (
    (target.shallow
      ? path.dirname(changedPath) === target.path || changedPath === target.path
      : isPathWithinDirectory(target.path, changedPath)) ||
    isPathWithinDirectory(changedPath, target.path)
  );
}

interface TargetStamp {
  shallow: boolean;
  value: string;
  symbolicLink: boolean;
}

interface Entry<T> {
  scope: CatalogCacheScope | null;
  retained: boolean;
  version: number;
  rescanVersion: number;
  builtRescanVersion: number;
  lastInvalidatedAt: number;
  snapshot: CatalogSnapshot<T> | undefined;
  bytes: number;
  pending: Promise<CatalogSnapshot<T>> | null;
  stamps: Map<string, TargetStamp>;
}

interface ObservedRoot {
  targets: Map<string, boolean>;
  path: string;
  shallow: boolean;
  ignoredPaths: string[];
}

export class CatalogCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly pending = new Set<Promise<CatalogSnapshot<T>>>();
  private bytes = 0;
  private disposed = false;
  private readonly limits = { entries: 32, bytes: 16 * 1024 * 1024 };

  constructor(_options?: CatalogObservationOptions) {}

  invalidate(scope?: CatalogCacheScope): void {
    for (const entry of this.entries.values()) {
      if (
        scope !== undefined &&
        (entry.scope === null ||
          entry.scope.cwd !== scope.cwd ||
          entry.scope.providerId !== scope.providerId)
      ) {
        continue;
      }

      entry.version++;
      entry.rescanVersion++;
      entry.lastInvalidatedAt = Date.now();
    }
  }

  async retain(scopes: readonly CatalogCacheScope[]): Promise<void> {
    const retained = new Set(
      scopes.map((scope) => JSON.stringify([scope.cwd, scope.providerId])),
    );

    for (const [key, entry] of this.entries)
      if (
        entry.scope === null ||
        !retained.has(JSON.stringify([entry.scope.cwd, entry.scope.providerId]))
      )
        this.remove(key);
  }

  async get(key: string, build: (observe: Observe) => Promise<T>): Promise<T> {
    return (await this.getSnapshot(key, build)).value;
  }

  async getSnapshot(
    key: string,
    build: (observe: Observe) => Promise<T>,
    scope: CatalogCacheScope | null = null,
  ): Promise<CatalogSnapshot<T>> {
    if (this.disposed) throw new Error("Command catalog is closed");
    let entry = this.entries.get(key);

    if (entry) this.entries.delete(key);
    else {
      entry = {
        scope:
          scope === null
            ? null
            : { cwd: scope.cwd, providerId: scope.providerId },
        retained: true,
        version: 0,
        rescanVersion: 0,
        builtRescanVersion: -1,
        lastInvalidatedAt: 0,
        snapshot: undefined,
        bytes: 0,
        pending: null,
        stamps: new Map(),
      };
    }

    this.entries.set(key, entry);

    if (entry.pending) return entry.pending;

    const current = entry;

    const pending = (async () => {
      const cachedValidationVersion = current.version;

      const cachedWatches =
        current.snapshot && current.builtRescanVersion === current.rescanVersion
          ? await this.observeStamps(current.stamps)
          : undefined;

      if (
        current.builtRescanVersion === current.rescanVersion &&
        current.snapshot !== undefined &&
        cachedWatches !== undefined &&
        (await this.unchanged(current.stamps)) &&
        cachedValidationVersion === current.version
      )
        return {
          value: current.snapshot.value,
          watches: cachedWatches,
        };

      const settleDeadline = Date.now() + MAX_INVALIDATION_SETTLE_MS;

      const waitForInvalidationSettle = async (): Promise<void> => {
        for (;;) {
          if (current.lastInvalidatedAt === 0) return;

          const now = Date.now();

          const remainingMs = Math.min(
            current.lastInvalidatedAt + INVALIDATION_SETTLE_DEBOUNCE_MS - now,
            settleDeadline - now,
          );

          if (remainingMs <= 0) return;

          await new Promise((resolve) => setTimeout(resolve, remainingMs));

          if (this.disposed) throw new Error("Command catalog is closed");
        }
      };

      for (let attempt = 0; attempt < 3; attempt++) {
        await waitForInvalidationSettle();
        const rescanVersion = current.rescanVersion;
        const stamps = new Map<string, TargetStamp>();
        const roots = new Map<string, ObservedRoot>();
        const rootKeys = new Set<string>();

        const value = await build(async (target, shallow = false) => {
          await this.observe(rootKeys, roots, target, shallow);
          stamps.set(path.resolve(target), await this.stamp(target, shallow));
          const physical = await fs.realpath(target).catch(() => target);

          if (physical !== target)
            stamps.set(physical, await this.stamp(physical, shallow));
        });

        if (this.disposed) throw new Error("Command catalog is closed");

        const validationVersion = current.version;

        if (
          rescanVersion !== current.rescanVersion ||
          !(await this.unchanged(stamps)) ||
          validationVersion !== current.version
        ) {
          const backoffMs = DISCOVERY_RETRY_BACKOFF_MS[attempt];

          if (backoffMs !== undefined) {
            await new Promise((resolve) => setTimeout(resolve, backoffMs));

            if (this.disposed) throw new Error("Command catalog is closed");
          }

          continue;
        }

        current.stamps = stamps;

        for (const rootKey of rootKeys) {
          const root = roots.get(rootKey);

          if (!root) continue;

          for (const target of root.targets.keys())
            if (!stamps.has(target)) root.targets.delete(target);

          if (root.targets.size > 0) continue;
          rootKeys.delete(rootKey);
          roots.delete(rootKey);
        }

        const bytes = Buffer.byteLength(JSON.stringify(value));

        if (bytes > this.limits.bytes)
          throw new Error("Command catalog exceeds the metadata memory budget");

        if (current.retained) {
          this.bytes += bytes - current.bytes;
          current.bytes = bytes;
        }

        const snapshot = {
          value,
          watches: this.snapshotWatches(rootKeys, roots, stamps),
        };

        current.snapshot = snapshot;
        current.builtRescanVersion = rescanVersion;
        this.prune(key);

        return snapshot;
      }

      throw new ExpectedCommandDispatchError(
        "command_catalog_changed",
        "Command catalog changed during discovery; retry after edits finish",
      );
    })();

    current.pending = pending;
    this.pending.add(pending);

    try {
      return await pending;
    } finally {
      current.pending = null;
      this.pending.delete(pending);
      this.prune(current.retained ? key : undefined);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled(this.pending);

    for (const key of this.entries.keys()) this.remove(key);
  }

  private async stamp(target: string, shallow: boolean): Promise<TargetStamp> {
    try {
      const stat = await fs.lstat(target);
      let value = `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;

      if (shallow && stat.isDirectory()) {
        const entries = (await fs.readdir(target, { withFileTypes: true }))
          .filter((entry) => !entry.isDirectory())
          .sort((a, b) => a.name.localeCompare(b.name));

        for (let start = 0; start < entries.length; start += 8) {
          const children = await Promise.all(
            entries.slice(start, start + 8).map(async (entry) => {
              const stamp = await this.stamp(
                path.join(target, entry.name),
                false,
              );

              return `\0${entry.name}:${stamp.value}`;
            }),
          );

          value += children.join("");
        }
      }

      return { value, shallow, symbolicLink: stat.isSymbolicLink() };
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return { value: "missing", shallow, symbolicLink: false };
      throw error;
    }
  }

  private async unchanged(stamps: Map<string, TargetStamp>): Promise<boolean> {
    const entries = [...stamps];

    for (let start = 0; start < entries.length; start += 8) {
      const matches = await Promise.all(
        entries
          .slice(start, start + 8)
          .map(
            async ([target, stamp]) =>
              (await this.stamp(target, stamp.shallow)).value === stamp.value,
          ),
      );

      if (matches.some((match) => !match)) return false;
    }

    return true;
  }

  private async observe(
    rootKeys: Set<string>,
    roots: Map<string, ObservedRoot>,
    target: string,
    shallow = false,
  ): Promise<void> {
    const logical = path.resolve(target);

    const physical = await fs.realpath(logical).catch((error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return logical;
      throw error;
    });

    await this.recordWatch(rootKeys, roots, physical, shallow);

    if (physical !== logical)
      await this.recordWatch(rootKeys, roots, logical, shallow);
  }

  private async recordWatch(
    rootKeys: Set<string>,
    roots: Map<string, ObservedRoot>,
    target: string,
    shallow: boolean,
  ): Promise<void> {
    let rootPath = target;
    let watchShallow = shallow;
    let rootKey: string | undefined;

    for (const [watchedKey, watched] of roots) {
      if (!watched.shallow && isPathWithinDirectory(watched.path, target)) {
        rootPath = watched.path;
        rootKey = watchedKey;
        break;
      }
    }

    if (rootKey === undefined) {
      for (;;) {
        try {
          const stat = await fs.stat(rootPath);

          if (!stat.isDirectory()) {
            rootPath = path.dirname(rootPath);
            watchShallow = true;
          }

          break;
        } catch (error) {
          if (!(
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "ENOENT"
          ))
            throw error;
          const parent = path.dirname(rootPath);

          if (parent === rootPath) throw error;
          rootPath = parent;
          watchShallow = true;
        }
      }

      rootKey = `${rootPath}\0${watchShallow}`;

      for (const [watchedKey, watched] of roots) {
        if (!watched.shallow && isPathWithinDirectory(watched.path, target)) {
          rootPath = watched.path;
          rootKey = watchedKey;
          break;
        }
      }
    }

    let root = roots.get(rootKey);

    if (!root) {
      root = {
        path: rootPath,
        shallow: watchShallow,
        ignoredPaths: ["**/node_modules/**", "**/.git/**"],
        targets: new Map(),
      };
      roots.set(rootKey, root);
    }

    root.targets.set(target, shallow);
    rootKeys.add(rootKey);
  }

  private async observeStamps(
    stamps: Entry<T>["stamps"],
  ): Promise<CatalogWatch[]> {
    const roots = new Map<string, ObservedRoot>();
    const rootKeys = new Set<string>();

    for (const [target, stamp] of [...stamps].sort(
      ([left], [right]) =>
        left.length - right.length || left.localeCompare(right),
    ))
      await this.recordWatch(rootKeys, roots, target, stamp.shallow);

    return this.snapshotWatches(rootKeys, roots, stamps);
  }

  private snapshotWatches(
    rootKeys: Set<string>,
    roots: Map<string, ObservedRoot>,
    stamps: Map<string, TargetStamp>,
  ): CatalogWatch[] {
    return [...rootKeys]
      .flatMap((rootKey) => {
        const root = roots.get(rootKey);

        return root && root.targets.size > 0
          ? [
              {
                rootPath: root.path,
                ignoredPaths: [...root.ignoredPaths],
                ...(root.shallow ? { shallow: true } : {}),
                targets: [...root.targets]
                  .map(([targetPath, shallow]) => ({
                    path: targetPath,
                    shallow,
                    ...(root.shallow && stamps.get(targetPath)?.symbolicLink
                      ? { symbolicLink: true }
                      : {}),
                  }))
                  .sort((left, right) => left.path.localeCompare(right.path)),
              },
            ]
          : [];
      })
      .sort((left, right) => left.rootPath.localeCompare(right.rootPath));
  }

  private prune(retain?: string): void {
    for (const [key, entry] of this.entries) {
      if (
        this.entries.size <= this.limits.entries &&
        this.bytes <= this.limits.bytes
      )
        break;

      if (key !== retain && !entry.pending) this.remove(key);
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);

    if (!entry) return;
    this.entries.delete(key);
    entry.retained = false;
    this.bytes -= entry.bytes;
    entry.bytes = 0;
  }
}
