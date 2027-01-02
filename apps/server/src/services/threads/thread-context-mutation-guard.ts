import { ApiError } from "../../errors.js";

const inFlightByThreadId = new Map<string, "exclusive" | number>();

export function threadMutation(threadId: string) {
  const active = inFlightByThreadId.get(threadId);

  return typeof active === "number" ? "sending" : active;
}

export class ThreadContextClearInProgressError extends ApiError {
  constructor() {
    super(409, "invalid_request", "Thread context is being cleared");
  }
}

async function withThreadContextMutationGuard<T>(
  threadId: string,
  mode: "exclusive" | "send",
  work: () => Promise<T>,
): Promise<T> {
  const inFlight = inFlightByThreadId.get(threadId) ?? 0;

  if (inFlight === "exclusive" || (inFlight !== 0 && mode === "exclusive")) {
    if (mode === "send") throw new ThreadContextClearInProgressError();
    throw new ApiError(
      409,
      "invalid_request",
      "Thread is processing another request",
    );
  }

  inFlightByThreadId.set(
    threadId,
    mode === "exclusive" ? "exclusive" : inFlight + 1,
  );

  try {
    return await work();
  } finally {
    const current = inFlightByThreadId.get(threadId);

    if (typeof current === "number" && current > 1)
      inFlightByThreadId.set(threadId, current - 1);
    else inFlightByThreadId.delete(threadId);
  }
}

export async function withThreadSendGuard<T>(
  threadId: string,
  work: () => Promise<T>,
): Promise<T> {
  return withThreadContextMutationGuard(threadId, "send", work);
}

export async function withThreadContextClearGuard<T>(
  threadId: string,
  work: () => Promise<T>,
): Promise<T> {
  return withThreadContextMutationGuard(threadId, "exclusive", work);
}
