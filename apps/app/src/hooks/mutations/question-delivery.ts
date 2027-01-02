import type { LinkedQuestion } from "@omnyo/domain";

export type LinkedSource = Pick<LinkedQuestion, "sourceThreadId" | "requestId">;

export const UNCONFIRMED_LINKED_ANSWER =
  "Couldn’t confirm the answer. Check the destination chat.";

export async function reconcileAnswer<T>(
  error: unknown,
  linked: LinkedSource | undefined,
  readMatchingAnswer: () => Promise<T | undefined>,
): Promise<T> {
  const status =
    error && typeof error === "object" && "status" in error
      ? Number(error.status)
      : undefined;

  if (status === undefined || ![401, 403, 404, 410].includes(status)) {
    const saved = await readMatchingAnswer().catch(() => undefined);

    if (saved !== undefined) return saved;
  }

  if (linked) throw new Error(UNCONFIRMED_LINKED_ANSWER, { cause: error });
  throw error;
}
