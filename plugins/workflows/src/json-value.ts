import type { JsonValue } from "./types.js";

export interface JsonStructureLimits {
  readonly bytes: number;
  readonly nodes: number;
  readonly depth: number;
}

export const SCHEMA_LIMITS: JsonStructureLimits = {
  bytes: 64 * 1024,
  nodes: 4_096,
  depth: 32,
};

export const VALUE_LIMITS: JsonStructureLimits = {
  bytes: 1024 * 1024,
  nodes: 100_000,
  depth: 128,
};

export const FORBIDDEN_JSON_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function quoteKey(value: string): string {
  const encoded = JSON.stringify(value);

  if (encoded === undefined) {
    throw new Error("Could not encode a JSON string");
  }

  return encoded;
}

function childPath(path: string, key: string, bracketed: boolean): string {
  return bracketed ? `${path}[${quoteKey(key)}]` : `${path}.${key}`;
}

interface WalkOptions {
  path: string;
  limits?: JsonStructureLimits;
  canonicalize?: boolean;
  bracketedKeys?: boolean;
}

function walkPlainJson(value: unknown, options: WalkOptions): string {
  const limits = options.limits;
  const canonicalize = options.canonicalize === true;
  const bracketed = options.bracketedKeys === true;
  const ancestors = new Set<object>();
  let nodes = 0;

  function visit(current: unknown, depth: number, currentPath: string): string {
    nodes += 1;

    if (limits !== undefined) {
      if (nodes > limits.nodes) {
        throw new Error(
          `${options.path} exceeds the ${limits.nodes} node limit`,
        );
      }

      if (depth > limits.depth) {
        throw new Error(
          `${options.path} exceeds the maximum depth of ${limits.depth}`,
        );
      }
    }

    if (current === null) return canonicalize ? "null" : "";

    if (typeof current === "string")
      return canonicalize ? quoteKey(current) : "";

    if (typeof current === "boolean")
      return canonicalize ? (current ? "true" : "false") : "";

    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        throw new Error(`${currentPath} contains a non-finite number`);
      }

      return canonicalize
        ? Object.is(current, -0)
          ? "0"
          : String(current)
        : "";
    }

    if (typeof current !== "object") {
      throw new Error(
        `${currentPath} is not JSON-compatible (${typeof current})`,
      );
    }

    if (ancestors.has(current)) {
      throw new Error(`${currentPath} contains a cyclic value (cycle)`);
    }

    ancestors.add(current);

    try {
      if (Array.isArray(current)) {
        if (Object.getPrototypeOf(current) !== Array.prototype) {
          throw new Error(
            `${currentPath} must use the standard Array prototype (unsafe prototype)`,
          );
        }

        for (const key of Reflect.ownKeys(current)) {
          if (typeof key === "symbol") {
            throw new Error(`${currentPath} contains a symbol property`);
          }

          if (key === "length") continue;
          const index = Number(key);

          if (
            !Number.isSafeInteger(index) ||
            index < 0 ||
            String(index) !== key ||
            index >= current.length
          ) {
            throw new Error(
              `${currentPath} contains non-index array property ${quoteKey(key)}`,
            );
          }
        }

        const entries: string[] = [];

        for (let index = 0; index < current.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(
            current,
            String(index),
          );

          if (descriptor === undefined) {
            throw new Error(`${currentPath} contains a sparse array`);
          }

          if (!("value" in descriptor)) {
            throw new Error(`${currentPath}[${index}] must be a data property`);
          }

          if (!descriptor.enumerable) {
            throw new Error(`${currentPath}[${index}] must be enumerable`);
          }

          const rendered = visit(
            descriptor.value,
            depth + 1,
            `${currentPath}[${index}]`,
          );

          if (canonicalize) entries.push(rendered);
        }

        return canonicalize ? `[${entries.join(",")}]` : "";
      }

      const prototype = Object.getPrototypeOf(current);

      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error(
          `${currentPath} must contain only plain objects and arrays (unsafe prototype)`,
        );
      }

      const keys: string[] = [];

      for (const key of Reflect.ownKeys(current)) {
        if (typeof key === "symbol") {
          throw new Error(`${currentPath} contains a symbol property`);
        }

        if (FORBIDDEN_JSON_KEYS.has(key)) {
          throw new Error(
            `${currentPath} contains forbidden key ${quoteKey(key)}`,
          );
        }

        keys.push(key);
      }

      if (canonicalize) keys.sort();

      const entries: string[] = [];

      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        const nextPath = childPath(currentPath, key, bracketed);

        if (descriptor === undefined || !("value" in descriptor)) {
          throw new Error(`${nextPath} must be a data property`);
        }

        if (!descriptor.enumerable) {
          throw new Error(`${nextPath} must be enumerable`);
        }

        const rendered = visit(descriptor.value, depth + 1, nextPath);

        if (canonicalize) entries.push(`${quoteKey(key)}:${rendered}`);
      }

      return canonicalize ? `{${entries.join(",")}}` : "";
    } finally {
      ancestors.delete(current);
    }
  }

  const output = visit(value, 0, options.path);

  if (limits !== undefined) {
    const serialized = canonicalize ? output : JSON.stringify(value);

    if (serialized === undefined)
      throw new Error(`${options.path} is not JSON`);
    const bytes = Buffer.byteLength(serialized, "utf8");

    if (bytes > limits.bytes) {
      throw new Error(
        `${options.path} exceeds the ${limits.bytes} byte limit (${bytes} bytes)`,
      );
    }
  }

  return output;
}

export function assertJsonValue(
  value: unknown,
  path = "result",
): asserts value is JsonValue {
  walkPlainJson(value, { path });
}

export function assertBoundedJson(
  value: unknown,
  path: string,
  limits: JsonStructureLimits,
): asserts value is JsonValue {
  walkPlainJson(value, { path, limits });
}

export function canonicalizeJson(value: unknown): string {
  return walkPlainJson(value, {
    path: "$",
    canonicalize: true,
    bracketedKeys: true,
  });
}

export function toJsonValue(value: unknown, path: string): JsonValue {
  assertJsonValue(value, path);

  return value;
}
