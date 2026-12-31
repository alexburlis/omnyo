import { isDeepStrictEqual } from "node:util";
import type { ThreadDeltaNotificationParams } from "@omnyo/plugin-sdk/provider-bridge";
import { codexHandledEventSchema } from "../schemas.js";

export const YIELD_UNTIL = "yieldUntil";

export type YieldOrigin = NonNullable<
  ThreadDeltaNotificationParams["yieldOrigin"]
>;

type Exchange =
  | { phase: "idle" }
  | { phase: "opened"; origin: YieldOrigin; input: unknown }
  | { phase: "sent"; origin: YieldOrigin; input: unknown }
  | {
      phase: "replied";
      origin: YieldOrigin;
      input: unknown;
      contentItems: unknown[];
    }
  | { phase: "completed"; origin: YieldOrigin };

export class CodexYieldExchange {
  private state: Exchange = { phase: "idle" };

  constructor(private readonly root: string) {}

  withdraw(): undefined {
    this.state = { phase: "idle" };

    return undefined;
  }

  take(request: {
    threadId: string;
    turnId: string | null;
    callId: string;
    arguments: unknown;
  }): YieldOrigin | undefined {
    const current = this.state;

    if (
      current.phase !== "opened" ||
      request.threadId !== this.root ||
      request.turnId !== current.origin.providerTurnId ||
      request.callId !== current.origin.providerCallId ||
      !isDeepStrictEqual(request.arguments, current.input)
    )
      return this.withdraw();

    this.state = { ...current, phase: "sent" };

    return current.origin;
  }

  replied(origin: YieldOrigin, response: unknown): void {
    const current = this.state;

    if (current.phase !== "sent" || current.origin !== origin) return;

    if (
      typeof response !== "object" ||
      response === null ||
      !("success" in response) ||
      response.success !== true ||
      !("contentItems" in response) ||
      !Array.isArray(response.contentItems)
    ) {
      this.withdraw();

      return;
    }

    this.state = {
      ...current,
      phase: "replied",
      contentItems: response.contentItems,
    };
  }

  observe(method: string, params: unknown): YieldOrigin | undefined {
    if (
      method === "error" ||
      method === "turn/started" ||
      method === "turn/plan/updated" ||
      method === "turn/diff/updated"
    )
      return this.withdraw();

    if (
      method !== "item/started" &&
      method !== "item/completed" &&
      method !== "turn/completed"
    )
      return undefined;

    const parsed = codexHandledEventSchema.safeParse({ method, params });

    if (!parsed.success) return this.withdraw();
    const event = parsed.data;
    const current = this.state;

    if (event.method === "turn/completed") {
      const { threadId, turn } = event.params;
      this.withdraw();

      return current.phase === "completed" &&
        threadId === this.root &&
        turn.id === current.origin.providerTurnId &&
        turn.status === "completed" &&
        !turn.error
        ? current.origin
        : undefined;
    }

    if (event.method !== "item/started" && event.method !== "item/completed")
      return this.withdraw();
    const { threadId, turnId, item } = event.params;

    if (threadId !== this.root || !turnId || !item.id) return this.withdraw();

    if (
      current.phase === "completed" &&
      turnId === current.origin.providerTurnId &&
      (item.type === "reasoning" ||
        (item.type === "agentMessage" &&
          item.phase !== "commentary" &&
          item.delivery !== "async"))
    )
      return undefined;

    if (item.type !== "dynamicToolCall" || item.tool !== YIELD_UNTIL)
      return this.withdraw();

    if (event.method === "item/started") {
      if (
        item.status !== "inProgress" ||
        item.success !== null ||
        (current.phase !== "idle" && current.phase !== "completed") ||
        (current.phase === "completed" &&
          current.origin.providerCallId === item.id)
      )
        return this.withdraw();

      const origin: YieldOrigin = {
        providerId: "codex",
        version: 1,
        providerThreadId: threadId,
        providerTurnId: turnId,
        providerCallId: item.id,
      };

      this.state = { phase: "opened", origin, input: item.arguments };

      return origin;
    }

    if (
      current.phase !== "replied" ||
      current.origin.providerCallId !== item.id ||
      current.origin.providerTurnId !== turnId ||
      item.status !== "completed" ||
      item.success !== true ||
      !isDeepStrictEqual(item.arguments, current.input) ||
      !isDeepStrictEqual(item.contentItems, current.contentItems)
    )
      return this.withdraw();

    this.state = { phase: "completed", origin: current.origin };

    return current.origin;
  }
}
