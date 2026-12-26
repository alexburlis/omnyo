import { Command } from "commander";
import {
  attentionCommandSchema,
  chatRequestCommandSchema,
} from "@omnyo/server-contract";
import { action } from "../action.js";
import { createCliOmnyoSdk } from "../client.js";
import { requireThreadIdOrSelf, outputJson, renderResult } from "./helpers.js";
import { resolveContextThreadId } from "../context-env.js";
import { agentUsesExplicitWaits, requireExplicitWaits } from "./wait.js";

interface Target {
  self?: boolean;
  json?: boolean;
}

function callbackOwner(id: string | undefined, opts: Target): string {
  const target = requireThreadIdOrSelf(id, opts);
  const invoking = resolveContextThreadId();

  if (invoking !== undefined && invoking !== target)
    throw new Error("A chat can change only its own callback dependency");

  return target;
}

export function registerAttentionCommands(
  program: Command,
  getUrl: () => string,
): void {
  if (program.commands.some((command) => command.name() === "question")) return;

  const questions = program
    .command("question")
    .description("Native required answers and optional steering");

  questions
    .command("adopt")
    .description("Transfer retained legacy plugin records to native ownership")
    .requiredOption("--plugin <id>")
    .option("--json")
    .action(
      action(async (opts: Target & { plugin: string }) => {
        if (opts.plugin !== "decisions" && opts.plugin !== "needs-you")
          throw new Error("Choose decisions or needs-you");

        const result = await createCliOmnyoSdk(
          getUrl(),
        ).experimental_attention.adopt({ pluginId: opts.plugin });

        if (!outputJson(opts, result)) console.log(JSON.stringify(result));
      }),
    );

  questions
    .command("list [threadId]")
    .option("--self")
    .option("--json")
    .action(
      action(async (id: string | undefined, opts: Target) => {
        const snapshot =
          await createCliOmnyoSdk(getUrl()).experimental_attention.snapshot();

        const target = id || opts.self ? requireThreadIdOrSelf(id, opts) : null;

        const result = snapshot.questions.filter(
          (question) => target === null || question.threadId === target,
        );

        if (!outputJson(opts, result))
          for (const question of result)
            console.log(
              `${question.id} r${question.revision} ${question.question.mode}: ${question.question.prompt}`,
            );
      }),
    );
  questions
    .command("command [threadId]")
    .description(
      "Open, update, answer, skip or withdraw questions using a typed JSON command",
    )
    .requiredOption("--value <json>")
    .option("--self")
    .option("--json")
    .action(
      action(
        async (id: string | undefined, opts: Target & { value: string }) => {
          const command = attentionCommandSchema.parse(JSON.parse(opts.value));

          if (["wait", "clear"].includes(command.action))
            throw new Error("Use omnyo callback for dependencies");

          const result = await createCliOmnyoSdk(
            getUrl(),
          ).experimental_attention.command({
            threadId: requireThreadIdOrSelf(id, opts),
            command,
          });

          if (!outputJson(opts, result)) console.log(JSON.stringify(result));
        },
      ),
    );

  const callbacks = program
    .command("callback")
    .description("Structured chat requests, replies and legacy callbacks");

  callbacks
    .command("request [threadId]")
    .description(
      "Send an authorized request, attach to an existing request, list inbound requests or store a reply",
    )
    .requiredOption(
      "--value <json>",
      "JSON command with action request, attach, inbound or reply",
    )
    .option("--self")
    .option("--json")
    .action(
      action(
        async (id: string | undefined, opts: Target & { value: string }) => {
          const threadId = callbackOwner(id, opts);

          const command = chatRequestCommandSchema.parse(
            JSON.parse(opts.value),
          );

          const sdk = createCliOmnyoSdk(getUrl());

          if (command.action === "request" || command.action === "attach")
            await requireExplicitWaits(sdk, threadId);
          renderResult(
            opts,
            await sdk.experimental_attention.chatRequests({
              threadId,
              command,
            }),
          );
        },
      ),
    );

  callbacks
    .command("waiting [threadId]")
    .alias("list")
    .description("List pending callbacks for this chat or the specified thread")
    .option("--self")
    .option("--json")
    .action(
      action(async (id: string | undefined, opts: Target) => {
        const threadId = requireThreadIdOrSelf(id, opts);

        const result = (
          await createCliOmnyoSdk(getUrl()).experimental_attention.snapshot()
        ).callbacks.filter((wait) => wait.threadId === threadId);

        if (!outputJson(opts, result)) console.log(JSON.stringify(result));
      }),
    );
  callbacks
    .command("wait [threadId]")
    .description("Register a marker callback on a legacy provider")
    .requiredOption("--from <threadId>")
    .requiredOption("--reason <text>")
    .option("--self")
    .option("--json")
    .action(
      action(
        async (
          id: string | undefined,
          opts: Target & { from: string; reason: string },
        ) => {
          const threadId = callbackOwner(id, opts);
          const sdk = createCliOmnyoSdk(getUrl());

          if (await agentUsesExplicitWaits(sdk, threadId))
            throw new Error(
              "Use omnyo callback request to request or attach to a specific job. Pass the returned handle to yieldUntil when independent work is finished.",
            );

          const result = await sdk.experimental_attention.command({
            threadId,
            command: {
              action: "wait",
              sourceThreadId: opts.from,
              reason: opts.reason,
            },
          });

          if (!outputJson(opts, result)) console.log(JSON.stringify(result));
        },
      ),
    );
  callbacks
    .command("clear [threadId]")
    .requiredOption("--id <waitId>")
    .option("--self")
    .option("--json")
    .action(
      action(async (id: string | undefined, opts: Target & { id: string }) => {
        const result = await createCliOmnyoSdk(
          getUrl(),
        ).experimental_attention.command({
          threadId: callbackOwner(id, opts),
          command: { action: "clear", id: opts.id },
        });

        if (!outputJson(opts, result)) console.log(JSON.stringify(result));
      }),
    );
}
