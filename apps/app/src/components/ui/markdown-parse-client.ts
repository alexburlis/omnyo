import { useEffect, useMemo, useRef, useState } from "react";
import type { Root } from "mdast";
import type { Processor } from "unified";
import { sameOriginWorkerUrl } from "@/lib/same-origin-worker-url";
import markdownParseWorkerUrl from "./markdown-parse.worker.ts?worker&url";

import type { MarkdownParseRequest } from "./markdown-parse-protocol.js";

const consumedTrees = new WeakSet<ParsedMarkdown>();

type WorkerResponseEnvelope =
  | {
      id: number;
      source: string;
      directives: boolean;
      tree: Root;
    }
  | {
      id: number;
      source: string;
      directives: boolean;
      error: string;
    };

function parseWorkerResponseEnvelope(
  data: unknown,
): WorkerResponseEnvelope | null {
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const { id, source, directives } = record;

  if (
    typeof id !== "number" ||
    !Number.isInteger(id) ||
    id <= 0 ||
    typeof source !== "string" ||
    typeof directives !== "boolean"
  ) {
    return null;
  }

  if (typeof record.tree === "object" && record.tree !== null) {
    const tree = record.tree as { type?: unknown; children?: unknown };

    if (tree.type === "root" && Array.isArray(tree.children)) {
      return { id, source, directives, tree: record.tree as Root };
    }
  }

  if (typeof record.error === "string") {
    return { id, source, directives, error: record.error };
  }

  return null;
}

interface ParsedMarkdown extends MarkdownParseRequest {
  tree: Root;
}

interface ParseJob extends MarkdownParseRequest {
  owner: symbol;
  timer: ReturnType<typeof setTimeout>;
  resolve: (parsed: ParsedMarkdown) => void;
  reject: (error: Error) => void;
}

interface ParseOwner {
  cancel: () => void;
  dispose: () => void;
  request: (
    source: string,
    directives: boolean,
    resolve: ParseJob["resolve"],
    reject: ParseJob["reject"],
  ) => void;
}

type WorkerSlot =
  | { kind: "stopped" }
  | { kind: "idle"; worker: Worker }
  | { kind: "busy"; worker: Worker; job: ParseJob };

const owners = new Set<symbol>();

const queued = new Map<symbol, ParseJob>();

const cancelledJobIds = new Set<number>();

let slot: WorkerSlot = { kind: "stopped" };

let nextId = 0;

function stopWorker(): void {
  cancelledJobIds.clear();

  if (slot.kind !== "stopped") {
    if (slot.kind === "busy") clearTimeout(slot.job.timer);
    slot.worker.terminate();
    slot = { kind: "stopped" };
  }
}

function failActive(message: string): void {
  const job = slot.kind === "busy" ? slot.job : null;
  stopWorker();

  if (job !== null) {
    clearTimeout(job.timer);
    job.reject(new Error(message));
    const pending = queued.get(job.owner);

    if (pending !== undefined) {
      clearTimeout(pending.timer);
      queued.delete(job.owner);
      pending.reject(new Error(message));
    }
  }

  drain();
}

function receiveMessage(event: MessageEvent<unknown>): void {
  if (slot.kind !== "busy") return;
  const { job, worker } = slot;
  const data = parseWorkerResponseEnvelope(event.data);

  if (data === null) {
    if (cancelledJobIds.delete(job.id)) {
      stopWorker();
      drain();

      return;
    }

    failActive("Markdown worker returned an invalid parse.");

    return;
  }

  if (
    data.id !== job.id ||
    data.source !== job.source ||
    data.directives !== job.directives
  ) {
    return;
  }

  if (cancelledJobIds.delete(job.id)) {
    clearTimeout(job.timer);
    slot = { kind: "idle", worker };
    drain();

    return;
  }

  if ("error" in data) {
    failActive("Markdown parse failed.");

    return;
  }

  slot = { kind: "idle", worker };
  clearTimeout(job.timer);
  job.resolve({
    id: job.id,
    source: job.source,
    directives: job.directives,
    tree: data.tree,
  });
  drain();
}

function ensureWorker(): Worker {
  if (slot.kind !== "stopped") return slot.worker;

  const created = new Worker(sameOriginWorkerUrl(markdownParseWorkerUrl), {
    type: "module",
  });

  created.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (slot.kind !== "stopped" && slot.worker === created) {
      receiveMessage(event);
    }
  });
  created.addEventListener("error", () => {
    if (slot.kind !== "stopped" && slot.worker === created) {
      failActive("Markdown worker failed.");
    }
  });
  created.addEventListener("messageerror", () => {
    if (slot.kind !== "stopped" && slot.worker === created) {
      failActive("Markdown worker returned an unreadable message.");
    }
  });
  slot = { kind: "idle", worker: created };

  return created;
}

function drain(): void {
  if (slot.kind === "busy") return;
  const job = queued.values().next().value;

  if (job === undefined) return;
  queued.delete(job.owner);

  try {
    const worker = ensureWorker();
    slot = { kind: "busy", worker, job };
    worker.postMessage({
      id: job.id,
      source: job.source,
      directives: job.directives,
    } satisfies MarkdownParseRequest);
  } catch {
    clearTimeout(job.timer);
    stopWorker();
    job.reject(new Error("Markdown worker could not start."));
    drain();
  }
}

function cancelOwner(owner: symbol): void {
  const pending = queued.get(owner);

  if (pending !== undefined) {
    clearTimeout(pending.timer);
    queued.delete(owner);
  }

  if (slot.kind === "busy" && slot.job.owner === owner) {
    cancelledJobIds.add(slot.job.id);
  }

  drain();
}

function acquireOwner(): ParseOwner {
  const owner = Symbol();
  owners.add(owner);

  return {
    cancel: () => cancelOwner(owner),
    dispose() {
      owners.delete(owner);
      cancelOwner(owner);

      if (owners.size === 0) stopWorker();
    },
    request(source, directives, resolve, reject) {
      const previous = queued.get(owner);

      if (previous !== undefined) clearTimeout(previous.timer);

      const job: ParseJob = {
        id: ++nextId,
        source,
        directives,
        owner,
        resolve,
        reject,
        timer: setTimeout(() => {
          if (slot.kind === "busy" && slot.job === job) {
            if (cancelledJobIds.delete(job.id)) {
              stopWorker();
              drain();
            } else {
              failActive("Markdown parse timed out.");
            }
          } else if (queued.get(owner) === job) {
            queued.delete(owner);
            reject(new Error("Markdown parse timed out."));
          }
        }, 2_000),
      };

      queued.set(owner, job);
      drain();
    },
  };
}

interface ParseGeneration {
  enabled: boolean;
}

interface ParseState {
  generation: ParseGeneration;
  config: object;
  source: string;
  directives: boolean;
  result: ParsedMarkdown | Error;
}

export function usePreparedMarkdownParse({
  config,
  directives,
  enabled,
  source,
}: {
  config: object;
  directives: boolean;
  enabled: boolean;
  source: string;
}): ParsedMarkdown | null {
  const owner = useRef<ParseOwner | null>(null);
  const generation = useMemo(() => ({ enabled }), [enabled]);
  const version = useRef(0);

  const previous = useRef<{
    config: object;
    directives: boolean;
    source: string;
  } | null>(null);

  const [state, setState] = useState<ParseState | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const acquired = acquireOwner();
    owner.current = acquired;

    return () => {
      version.current += 1;
      owner.current = null;
      previous.current = null;
      acquired.dispose();
    };
  }, [enabled]);

  useEffect(() => {
    const acquired = owner.current;

    if (!enabled || acquired === null) return;
    const currentVersion = ++version.current;
    const prior = previous.current;

    if (
      prior === null ||
      prior.config !== config ||
      prior.directives !== directives ||
      !source.startsWith(prior.source)
    ) {
      acquired.cancel();
    }

    previous.current = { config, directives, source };

    const update = (result: ParsedMarkdown | Error) => {
      if (version.current !== currentVersion || owner.current !== acquired)
        return;
      setState({ generation, config, directives, source, result });
    };

    acquired.request(source, directives, update, update);
  }, [config, directives, enabled, generation, source]);

  if (
    !enabled ||
    state === null ||
    state.generation !== generation ||
    state.config !== config ||
    state.directives !== directives ||
    state.source !== source
  ) {
    return null;
  }

  if (state.result instanceof Error) throw state.result;

  return state.result;
}

export function remarkPreparedMarkdown(
  this: Processor,
  {
    directives,
    prepared,
    source,
  }: { directives: boolean; prepared: ParsedMarkdown; source: string },
): void {
  if (prepared.source !== source || prepared.directives !== directives) {
    throw new Error("Markdown parse does not match the current message.");
  }

  this.parser = (value) => {
    if (value !== source) {
      throw new Error("Markdown parser received a different message.");
    }

    if (!consumedTrees.has(prepared)) {
      consumedTrees.add(prepared);

      return prepared.tree;
    }

    return structuredClone(prepared.tree);
  };
}
