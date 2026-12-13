import { checkWorkAttempt } from "../threads/work-assignments.js";
import type { PluginAgentToolContext } from "@omnyo/plugin-sdk";
import { getThread, botReservations, type DbConnection } from "@omnyo/db";
import { and, eq, isNull } from "drizzle-orm";
import {
  botDigest,
  currentAllowance,
  threadScope,
  type ResolveBotPolicy,
} from "../threads/bot-ledger.js";
import { ApiError } from "../../errors.js";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  CredentialRedactionError,
  createCredentialTextRedactor,
  getErrorMessage,
  type ToolCallResponse,
} from "@omnyo/domain";
import type { ServerLogger } from "../../types.js";

export function invokingToolScope(
  db: DbConnection,
  ctx: Pick<PluginAgentToolContext, "threadId" | "projectId">,
  toolName: string,
  resolve?: ResolveBotPolicy,
) {
  const thread = getThread(db, ctx.threadId);

  if (
    !thread ||
    (thread.protectionDigest == null && thread.protectionScopeJson == null)
  )
    return null;

  const deny = (): never => {
    throw new ApiError(
      409,
      "bot_policy_hold",
      "Protected tool access is unavailable",
    );
  };

  if (
    !resolve ||
    thread.projectId !== ctx.projectId ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null
  )
    return deny();

  const runs = db
    .select()
    .from(botReservations)
    .where(
      and(
        eq(botReservations.threadId, thread.id),
        isNull(botReservations.settledAt),
      ),
    )
    .all();

  const run = runs[0];

  if (
    runs.length !== 1 ||
    !run ||
    run.state.phase !== "running" ||
    !run.deadline ||
    run.deadline <= Date.now() ||
    !run.intent.route.tools.includes(toolName)
  )
    return deny();
  checkWorkAttempt(db, thread.id);
  const scope = threadScope(run.intent);
  const p = resolve(structuredClone(run.intent), run.actor);

  if (
    p.kind !== "verified" ||
    !p.confinement ||
    !currentAllowance(run.intent, p, Date.now(), run.budget.routeDigest) ||
    !p.transcriptFence ||
    p.intentDigest !== run.digest ||
    run.digest !== botDigest(run.intent) ||
    thread.protectionDigest !== botDigest(scope) ||
    thread.protectionScopeJson !== JSON.stringify(scope)
  )
    return deny();

  return Object.freeze(scope);
}

export const PLUGIN_TOOL_CALL_AWAITING_USER_RESULT_TEXT =
  "The request is shown to the user. A successful result will arrive separately. Do not ask again or assume an answer. Continue independent work; if blocked, briefly say what you are waiting for and end your turn.";

export interface RunPluginToolCallArgs {
  pluginId: string;
  threadId: string;
  callId: string;
  toolName: string;
  roundTrip: AbortSignal;
  knownCredentialValues?: readonly string[];
  invoke(signal: AbortSignal): Promise<ToolCallResponse>;
  onDetachedResult(response: ToolCallResponse): Promise<void>;
}

interface TrackedPluginToolCall {
  pluginId: string;
  threadId: string;
  callId: string;
  toolName: string;
  controller: AbortController;
  live(): boolean;
  detachWith(response: ToolCallResponse): void;
}

const activeCall = new AsyncLocalStorage<TrackedPluginToolCall>();

export function nativeQuestionOrigin(pluginId: string) {
  const call = activeCall.getStore();

  if (
    !call ||
    !call.live() ||
    call.controller.signal.aborted ||
    pluginId !== "ask-user-question" ||
    call.pluginId !== pluginId ||
    call.toolName !== "AskUserQuestion"
  )
    return undefined;

  return call.threadId;
}

function stubResponse(text: string): ToolCallResponse {
  return { success: true, contentItems: [{ type: "inputText", text }] };
}

export function detachActivePluginToolCallForUserInput(): void {
  activeCall
    .getStore()
    ?.detachWith(stubResponse(PLUGIN_TOOL_CALL_AWAITING_USER_RESULT_TEXT));
}

function failedToolCallResponse(
  toolName: string,
  error: unknown,
): ToolCallResponse {
  return {
    success: false,
    contentItems: [
      {
        type: "inputText",
        text: `Tool "${toolName}" failed: ${getErrorMessage(error)}`,
      },
    ],
  };
}

export class PluginToolCallRegistry {
  private readonly calls = new Set<TrackedPluginToolCall>();
  private readonly logger: ServerLogger;

  constructor(args: { logger: ServerLogger }) {
    this.logger = args.logger;
  }

  run(args: RunPluginToolCallArgs): Promise<ToolCallResponse> {
    const controller = new AbortController();
    let detachWith: (response: ToolCallResponse) => void = () => undefined;

    const tracked: TrackedPluginToolCall = {
      pluginId: args.pluginId,
      threadId: args.threadId,
      callId: args.callId,
      toolName: args.toolName,
      controller,
      live: () => this.calls.has(tracked),
      detachWith: (response) => detachWith(response),
    };

    this.calls.add(tracked);

    return new Promise<ToolCallResponse>((resolve) => {
      let detached = false;
      let settled = false;

      const abort = () => {
        controller.abort(args.roundTrip.reason);
        settle(failedToolCallResponse(args.toolName, args.roundTrip.reason));
      };

      detachWith = (response) => {
        if (settled || detached || controller.signal.aborted) return;
        detached = true;
        args.roundTrip.removeEventListener("abort", abort);
        resolve(response);
      };

      const settle = (result: ToolCallResponse) => {
        if (settled) return;
        settled = true;
        let response: ToolCallResponse;

        try {
          const redactText = createCredentialTextRedactor(
            args.knownCredentialValues ?? [],
          );

          response = {
            ...result,
            contentItems: result.contentItems.map((item) =>
              item.type === "inputText"
                ? { ...item, text: redactText(item.text) }
                : item,
            ),
          };
        } catch (error) {
          if (!(error instanceof CredentialRedactionError)) throw error;
          response = {
            success: false,
            contentItems: [
              {
                type: "inputText",
                text: "Tool result could not be safely redacted; content withheld",
              },
            ],
          };
        }

        args.roundTrip.removeEventListener("abort", abort);
        this.calls.delete(tracked);

        if (!detached) {
          resolve(response);

          return;
        }

        if (controller.signal.aborted) {
          this.logger.info(
            {
              threadId: args.threadId,
              callId: args.callId,
              tool: args.toolName,
              reason: controller.signal.reason,
            },
            "Dropped a detached plugin tool result after its thread or plugin went away",
          );

          return;
        }

        void args.onDetachedResult(response).catch((error: unknown) => {
          this.logger.warn(
            {
              err: error,
              threadId: args.threadId,
              callId: args.callId,
              tool: args.toolName,
            },
            "Failed to deliver a detached plugin tool result",
          );
        });
      };

      args.roundTrip.addEventListener("abort", abort, { once: true });

      if (args.roundTrip.aborted) {
        abort();

        return;
      }

      let invocation: Promise<ToolCallResponse>;

      try {
        invocation = activeCall.run(tracked, () =>
          args.invoke(controller.signal),
        );
      } catch (error) {
        invocation = Promise.reject(error);
      }

      invocation.then(settle, (error: unknown) => {
        settle(failedToolCallResponse(args.toolName, error));
      });
    });
  }

  abortForThreads(threadIds: readonly string[], reason: string): void {
    const ids = new Set(threadIds);

    for (const call of this.calls) {
      if (ids.has(call.threadId)) call.controller.abort(reason);
    }
  }

  abortForPlugin(pluginId: string, reason: string): void {
    for (const call of this.calls) {
      if (call.pluginId === pluginId) call.controller.abort(reason);
    }
  }

  get size(): number {
    return this.calls.size;
  }
}

let registry: PluginToolCallRegistry | undefined;

export function setPluginToolCallRegistry(
  next: PluginToolCallRegistry | undefined,
): void {
  registry = next;
}

export function requirePluginToolCallRegistry(): PluginToolCallRegistry {
  if (!registry) {
    throw new Error("Plugin tool call registry is not installed");
  }

  return registry;
}

export function abortPluginToolCallsForThreads(
  threadIds: readonly string[],
  reason: string,
): void {
  registry?.abortForThreads(threadIds, reason);
}

export function abortPluginToolCallsForPlugin(
  pluginId: string,
  reason: string,
): void {
  registry?.abortForPlugin(pluginId, reason);
}
