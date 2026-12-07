import { randomUUID } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { assertNever } from "./assert-never.js";
import {
  RUN_DECISION_RENDERER_ID,
  runDecisionAnswerSchema,
  type RunDecisionAnswer,
  type RunDecisionPayload,
} from "./contracts/run-decision.js";
import { attentionView } from "./rpc.js";
import type { AttentionItem, StateMachineService } from "./service.js";

const formLifetimeMs = 7 * 24 * 60 * 60 * 1000;

const syncEveryMs = 60_000;

const failureBackoffMs = 5 * 60_000;

const missingThreadErrorSchema = z.object({
  status: z.number().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
});

type HomeQuestionUi = Pick<PluginApi["ui"], "requestInput">;

type HomeQuestionLog = Pick<PluginApi["log"], "warn">;

type FormDescription = { title: string; detail?: string };

type RunnerState =
  | { kind: "stopped" }
  | {
      kind: "running";
      interval: ReturnType<typeof setInterval>;
      debounce: ReturnType<typeof setTimeout> | null;
    };

type QuestionState =
  | { kind: "open"; controller: AbortController; lastError: string | null }
  | { kind: "retry-ready"; lastError: string | null }
  | { kind: "backoff"; retryAt: number; lastError: string | null }
  | { kind: "dismissed" };

type AskOutcome =
  | { kind: "resolved" }
  | { kind: "aborted" }
  | { kind: "dismissed" }
  | { kind: "retry"; lastError: string }
  | { kind: "backoff"; retryAt: number; lastError: string | null };

export class HomeQuestions {
  private readonly questions = new Map<string, QuestionState>();
  private runner: RunnerState = { kind: "stopped" };

  constructor(
    private readonly ui: HomeQuestionUi,
    private readonly log: HomeQuestionLog,
    private readonly service: StateMachineService,
    private readonly clock: () => number = Date.now,
    private readonly ensureThreadActive?: (threadId: string) => Promise<void>,
  ) {}

  get trackedCount(): number {
    return this.questions.size;
  }

  async run(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;

    const interval = setInterval(() => this.sync(), syncEveryMs);
    this.runner = { kind: "running", interval, debounce: null };
    this.sync();

    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });

    if (this.runner.kind === "running") {
      clearInterval(this.runner.interval);

      if (this.runner.debounce !== null) clearTimeout(this.runner.debounce);
    }

    this.runner = { kind: "stopped" };

    for (const state of this.questions.values())
      if (state.kind === "open") state.controller.abort();
  }

  schedule(): void {
    if (this.runner.kind !== "running" || this.runner.debounce !== null) return;

    const debounce = setTimeout(() => {
      if (this.runner.kind === "running") {
        this.runner = { ...this.runner, debounce: null };
        this.sync();
      }
    }, 250);

    this.runner = { ...this.runner, debounce };
  }

  sync(): void {
    if (this.runner.kind !== "running") return;

    const current = this.service.listHomeAttention();
    const live = new Set(current.map(({ item }) => item.attentionId));

    for (const [attentionId, state] of this.questions) {
      if (live.has(attentionId)) continue;

      if (state.kind === "open") state.controller.abort();
      this.questions.delete(attentionId);
    }

    for (const { item, homeThreadId } of current) {
      const state = this.questions.get(item.attentionId);

      if (state === undefined) {
        void this.ask(item, homeThreadId, null);
        continue;
      }

      switch (state.kind) {
        case "retry-ready":
          void this.ask(item, homeThreadId, state.lastError);
          break;
        case "backoff":
          if (state.retryAt <= this.clock()) void this.ask(item, homeThreadId, state.lastError);
          break;
        case "open":
        case "dismissed":
          break;
        default:
          assertNever(state);
      }
    }
  }

  private async ask(
    item: AttentionItem,
    homeThreadId: string,
    lastError: string | null,
  ): Promise<void> {
    const controller = new AbortController();
    this.questions.set(item.attentionId, { kind: "open", controller, lastError });

    let outcome: AskOutcome = { kind: "aborted" };

    try {
      outcome = await this.requestAndResolve(item, homeThreadId, lastError, controller.signal);
    } finally {
      const active = this.questions.get(item.attentionId);

      if (active?.kind === "open" && active.controller === controller) {
        switch (outcome.kind) {
          case "resolved":
          case "aborted":
            this.questions.delete(item.attentionId);
            break;
          case "dismissed":
            this.questions.set(item.attentionId, { kind: "dismissed" });
            break;
          case "retry":
            this.questions.set(item.attentionId, {
              kind: "retry-ready",
              lastError: outcome.lastError,
            });
            break;
          case "backoff":
            this.questions.set(item.attentionId, {
              kind: "backoff",
              retryAt: outcome.retryAt,
              lastError: outcome.lastError,
            });
            break;
          default:
            assertNever(outcome);
        }
      }

      this.schedule();
    }
  }

  private async requestAndResolve(
    item: AttentionItem,
    homeThreadId: string,
    lastError: string | null,
    signal: AbortSignal,
  ): Promise<AskOutcome> {
    let result: Awaited<ReturnType<HomeQuestionUi["requestInput"]>>;

    try {
      if (this.ensureThreadActive) await this.ensureThreadActive(homeThreadId);

      const view = attentionView(this.service, item);
      const label = `${view.machineName}: ${view.title}`;

      const payload: RunDecisionPayload = {
        ...view,
        lastError,
      };

      result = await this.ui.requestInput(
        {
          threadId: homeThreadId,
          rendererId: RUN_DECISION_RENDERER_ID,
          title: label,
          payload,
          timeoutMs: formLifetimeMs,
          presentation: {
            label: { pending: `Waiting for you: ${label}`, completed: `Decided: ${label}` },
            icon: { glyph: "Workflow" },
          },
          describeSubmission: (value) => {
            const answer = runDecisionAnswerSchema.safeParse(value);

            const decision = answer.success
              ? view.decisions.find((option) => option.name === answer.data.decision)
              : undefined;

            const note = answer.success ? answer.data.evidence.trim() : "";

            const description: FormDescription = {
              title: `Decided: ${decision?.label ?? "an option"}`,
            };

            if (note !== "") description.detail = note;

            return description;
          },
        },
        { signal },
      );
    } catch (error) {
      if (signal.aborted) return { kind: "aborted" };

      const parsed = missingThreadErrorSchema.safeParse(error);

      if (
        (error instanceof Error && /thread does not exist/i.test(error.message)) ||
        (parsed.success &&
          (parsed.data.status === 404 ||
            parsed.data.code === "NOT_FOUND" ||
            (parsed.data.message !== undefined &&
              /thread does not exist/i.test(parsed.data.message))))
      ) {
        this.log.warn(
          `State Machines dismissed the question for ${item.attentionId} because chat ${homeThreadId} no longer exists.`,
        );

        return { kind: "dismissed" };
      }

      this.log.warn(
        `State Machines couldn't open the question for ${item.attentionId} in chat ${homeThreadId}: ${error instanceof Error ? error.message : "unknown error"}`,
      );

      return { kind: "backoff", retryAt: this.clock() + failureBackoffMs, lastError };
    }

    if (result.outcome === "submitted") {
      const answer = runDecisionAnswerSchema.safeParse(result.value);

      if (!answer.success)
        return { kind: "retry", lastError: "That answer was incomplete. Choose again." };

      return this.resolve(item, answer.data);
    }

    if (result.reason === "user" || result.reason === "thread-deleted")
      return { kind: "dismissed" };

    if (result.reason === "request-aborted") return { kind: "aborted" };

    return { kind: "backoff", retryAt: this.clock() + syncEveryMs, lastError };
  }

  private async resolve(item: AttentionItem, answer: RunDecisionAnswer): Promise<AskOutcome> {
    try {
      const instance = this.service.inspectInstance({ instanceId: item.instanceId });

      await this.service.resolveAttention({
        instanceId: item.instanceId,
        attentionId: item.attentionId,
        entryId: item.entryId,
        expectedRevision: instance.revision,
        decision: answer.decision,
        evidence: answer.evidence.trim(),
        requestId: `chat-${item.attentionId}-${randomUUID()}`,
      });

      return { kind: "resolved" };
    } catch (error) {
      return {
        kind: "retry",
        lastError: error instanceof Error ? error.message : "The decision couldn't be recorded.",
      };
    }
  }
}
