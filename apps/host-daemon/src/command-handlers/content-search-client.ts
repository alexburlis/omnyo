import {
  CONTENT_SEARCH_TTL_MS,
  contentSearchResultSchema,
  type ContentSearchResult,
} from "@omnyo/host-daemon-contract";
import type { CommandOf } from "../command-dispatch-support.js";
import { createFileSearchWorker } from "./file-search-client.js";

type SearchCommand = CommandOf<"host.content_search_v1">;

export type ContentWorkerRequest = Pick<
  SearchCommand,
  "path" | "excludeNames" | "operation"
> & { kind: "content"; deadline: number };

const jobs = new Map<string, SearchJob>();

const MAX_WORKERS = 4;

class SearchJob {
  private readonly worker = createFileSearchWorker();
  private readonly expiry = setTimeout(
    () => this.stop({ kind: "expired" }),
    CONTENT_SEARCH_TTL_MS,
  ).unref();
  private pending: ((value: ContentSearchResult) => void) | undefined;

  constructor(
    readonly sessionId: string,
    readonly path: string,
    private readonly id: string,
  ) {
    this.worker.on("error", () => this.stop({ kind: "failed" }));
    this.worker.on("exit", () => this.stop({ kind: "failed" }));
    this.worker.on("message", (message: unknown) => {
      const parsed = contentSearchResultSchema.safeParse(message);

      if (!parsed.success || parsed.data.kind === "failed") {
        this.stop({ kind: "failed" });

        return;
      }

      this.pending?.(parsed.data);
    });
  }

  run({
    path,
    excludeNames,
    operation,
  }: SearchCommand): Promise<ContentSearchResult> {
    if (this.pending) return Promise.resolve({ kind: "busy" });

    return new Promise((resolve) => {
      const timeout = setTimeout(() => this.stop({ kind: "timeout" }), 5000);
      this.pending = (value) => {
        this.pending = undefined;
        clearTimeout(timeout);
        resolve(value);
      };

      this.worker.postMessage({
        kind: "content",
        path,
        excludeNames,
        operation,
        deadline: Date.now() + 4950,
      } satisfies ContentWorkerRequest);
    });
  }

  stop(result: ContentSearchResult) {
    if (jobs.get(this.id) !== this) return;
    jobs.delete(this.id);
    clearTimeout(this.expiry);
    this.pending?.(result);
    void this.worker.terminate();
  }
}

export function cancelSessionSearches(sessionId: string) {
  for (const job of jobs.values())
    if (job.sessionId === sessionId) job.stop({ kind: "cancelled" });
}

export async function searchContents(
  command: SearchCommand,
): Promise<ContentSearchResult> {
  const { searchId, sessionId, path, operation } = command;
  const current = jobs.get(searchId);

  if (current && (current.sessionId !== sessionId || current.path !== path))
    return { kind: "expired" };

  if (operation.kind === "cancel") {
    current?.stop({ kind: "cancelled" });

    return { kind: "cancelled" };
  }

  if (operation.kind === "start") {
    if (current || jobs.size >= MAX_WORKERS) return { kind: "busy" };
    const job = new SearchJob(sessionId, path, searchId);
    jobs.set(searchId, job);

    return job.run(command);
  }

  return current?.run(command) ?? { kind: "expired" };
}
