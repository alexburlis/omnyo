import type { VerifiedDesktopGrant } from "./desktop-session.js";

import type { WorkspaceRole as MembershipRole } from "@omnyo/domain";

export type { MembershipRole };

export type StreamBinding =
  | {
      kind: "gate";
      label: string;
      ownerUserId: string;
      userId: string;
      role: MembershipRole;
      sessionId: string;
      exp: number;
    }
  | {
      kind: "desktop";
      label: string;
      ownerUserId: string;
      userId: string;
      role: MembershipRole;
      grant: VerifiedDesktopGrant;
      exp: number;
    }
  | {
      kind: "machine-credential";
      label: string;
      ownerUserId: string;
      userId: string;
      role: MembershipRole;
      machineId: string;
      credentialHash: string;
    }
  | { kind: "anonymous"; label: string; ownerUserId: string; userId: string };

export interface TrackedStream {
  readonly binding: StreamBinding;
  close(reason: string): void;
  settle(): void;
}

export class StreamTracker {
  private readonly streams = new Set<TrackedStream>();

  add(stream: TrackedStream): () => void {
    this.streams.add(stream);

    return () => {
      this.streams.delete(stream);
    };
  }

  all(): readonly TrackedStream[] {
    return [...this.streams];
  }

  get size(): number {
    return this.streams.size;
  }
}

export interface MeteredBody {
  stream: ReadableStream<Uint8Array>;
  abort(reason: string): void;
}

export function meteredBody(
  body: ReadableStream<Uint8Array>,
  onBytes: (bytes: number) => void,
  onEnd: (outcome: "complete" | "aborted") => void,
): MeteredBody {
  const reader = body.getReader();

  type MeteredBodyState =
    | {
        kind: "open";
        controller: ReadableStreamDefaultController<Uint8Array> | null;
      }
    | { kind: "ended" };

  let bodyState: MeteredBodyState = { kind: "open", controller: null };

  const currentBodyState = (): MeteredBodyState => bodyState;

  const finish = (
    outcome: "complete" | "aborted",
  ): ReadableStreamDefaultController<Uint8Array> | null | undefined => {
    if (bodyState.kind === "ended") return undefined;
    const { controller } = bodyState;
    bodyState = { kind: "ended" };
    onEnd(outcome);

    return controller;
  };

  reader.closed.catch((error: unknown) => {
    finish("aborted")?.error(error);
  });

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        if (bodyState.kind === "open") {
          bodyState = { kind: "open", controller };
        }
      },
      async pull(controller) {
        let chunk: ReadableStreamReadResult<Uint8Array>;

        try {
          chunk = await reader.read();
        } catch (error) {
          if (finish("aborted") !== undefined) controller.error(error);

          return;
        }

        if (currentBodyState().kind === "ended") return;

        if (chunk.done) {
          finish("complete");
          controller.close();

          return;
        }

        onBytes(chunk.value.byteLength);

        if (currentBodyState().kind === "ended") return;
        controller.enqueue(chunk.value);
      },
      cancel(reason) {
        finish("aborted");

        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );

  return {
    stream,
    abort(reason) {
      const controller = finish("aborted");

      if (controller === undefined) return;
      const error = new Error(reason);
      controller?.error(error);
      reader.cancel(error).catch(() => undefined);
    },
  };
}

const DAY_MS = 86_400_000;

export interface DailyByteBudget {
  exhausted(key: string): boolean;
  add(key: string, bytes: number): void;
  used(key: string): number;
  prune(): void;
  readonly size: number;
}

export function createDailyByteBudget(
  limitBytes: number,
  now: () => number,
): DailyByteBudget {
  const usage = new Map<string, { day: number; bytes: number }>();
  const today = () => Math.floor(now() / DAY_MS);

  const used = (key: string) => {
    const entry = usage.get(key);

    return entry !== undefined && entry.day === today() ? entry.bytes : 0;
  };

  return {
    exhausted: (key) => used(key) >= limitBytes,
    add(key, bytes) {
      const day = today();
      const entry = usage.get(key);

      if (entry === undefined || entry.day !== day) {
        usage.set(key, { day, bytes });

        return;
      }

      entry.bytes += bytes;
    },
    used,
    prune() {
      const day = today();

      for (const [key, entry] of usage) {
        if (entry.day !== day) usage.delete(key);
      }
    },
    get size() {
      return usage.size;
    },
  };
}
