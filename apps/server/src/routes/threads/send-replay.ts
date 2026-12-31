import { hash } from "node:crypto";
import type { SendMessageResponse } from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { InboxActor } from "../../services/inbox/actor.js";

const WINDOW_MS = 120_000;

const MAX_SENDS = 1_024;

const MAX_RECEIPTS = 8_192;

/** Queued replies can include the full prompt. */
const MAX_CHARS = 4 * 1024 * 1024;

interface SendIdentity {
  userId: string;
  ownerUserId: string;
  threadId: string;
  actor: InboxActor;
  key: string;
}

interface Receipt {
  digest: string;
  json: string | null;
  expiresAt: number;
}

/** Per-server transport retries. Durable submissions and turn request IDs are independent. */
export class SendReplay {
  private readonly pending = new Map<
    string,
    { digest: string; result: Promise<string> }
  >();
  private readonly completed = new Map<string, Receipt>();
  private chars = 0;
  private expiry?: NodeJS.Timeout;

  private trim(now: number, reserve = 0) {
    // INVARIANT: One idle timer expires receipts in insertion order.
    for (const [id, receipt] of this.completed) {
      if (
        receipt.expiresAt > now &&
        this.completed.size + reserve <= MAX_RECEIPTS
      ) {
        this.scheduleExpiry(receipt.expiresAt - now);
        break;
      }

      this.completed.delete(id);
      this.chars -= receipt.json?.length ?? 0;
    }
  }

  private scheduleExpiry(delay: number) {
    if (this.expiry) return;
    this.expiry = setTimeout(() => {
      this.expiry = undefined;
      this.trim(Date.now());
    }, delay).unref();
  }

  async run(
    { userId, ownerUserId, threadId, actor, key }: SendIdentity,
    body: string,
    send: () => Promise<SendMessageResponse>,
  ): Promise<string> {
    if (!key || key.length > 128 || key.includes(","))
      throw new ApiError(400, "invalid_request", "Invalid Idempotency-Key.");

    const id = JSON.stringify([userId, ownerUserId, threadId, actor, key]);
    const digest = hash("sha256", body);
    const previous = this.pending.get(id) ?? this.completed.get(id);

    if (previous && ("result" in previous || previous.expiresAt > Date.now())) {
      if (previous.digest !== digest)
        throw new ApiError(
          409,
          "idempotency_key_conflict",
          "This Idempotency-Key was used for a different send.",
        );

      if ("result" in previous) return previous.result;

      if (previous.json === null)
        throw new ApiError(
          409,
          "send_already_accepted",
          "This send already succeeded. Refresh the chat to see the result.",
        );

      return previous.json;
    }

    if (this.pending.size >= MAX_SENDS)
      throw new ApiError(503, "send_busy", "Too many pending sends.", {
        retryable: true,
      });

    const result = send().then((response) => JSON.stringify(response));
    this.pending.set(id, { digest, result });

    try {
      const json = await result;
      const now = Date.now();

      this.trim(now, 1);

      // SAFETY: Remember success even when a queued reply exceeds the cache budget.
      const saved =
        json.length <= 128 || this.chars + json.length <= MAX_CHARS
          ? json
          : null;

      this.completed.set(id, {
        digest,
        json: saved,
        expiresAt: now + WINDOW_MS,
      });
      this.chars += saved?.length ?? 0;
      this.scheduleExpiry(WINDOW_MS);

      return json;
    } finally {
      this.pending.delete(id);
    }
  }
}
