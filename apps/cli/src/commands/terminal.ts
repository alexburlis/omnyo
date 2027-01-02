import { Buffer } from "node:buffer";
import { stripVTControlCharacters } from "node:util";
import { Command, Option } from "commander";
import {
  INBOX_TERMINAL_EXIT_EVENT_PREFIX,
  inboxWaitRegisterRequestSchema,
  TERMINAL_DATA_MAX_BYTES,
} from "@omnyo/domain";
import type {
  TerminalCreateScope,
  TerminalForegroundResult,
  TerminalListScope,
} from "@omnyo/sdk";
import { createNodeWebsocketFactory } from "@omnyo/sdk/node-websocket";
import {
  terminalAdmissionSchema,
  terminalServerMessageSchema,
  type TerminalSession,
} from "@omnyo/server-contract";
import { action, CliExitError, CliUsageError } from "../action.js";
import { createCliOmnyoSdk, resolveCliCallerHeaders } from "../client.js";
import { agentUsesExplicitWaits, waitRegistration } from "./wait.js";
import {
  resolveContextProjectId,
  resolveContextThreadId,
} from "../context-env.js";
import { terminalScopeHint } from "../context-hints.js";
import { durationHelp, parseDurationMs } from "../duration.js";
import { columnWidths, printBorderlessTable } from "../table.js";
import { outputJson } from "./helpers.js";
import {
  resolveMachineHostId,
  resolveMachineId,
  resolveMachineTargetOption,
} from "./machine.js";

const DEFAULT_COLS = 80;

const DEFAULT_ROWS = 24;

const TERMINAL_WAIT_TIMEOUT_EXIT_CODE = 124;

interface TerminalJsonOptions {
  json?: boolean;
}

interface TerminalScopeOptions {
  cwd?: string;
  environment?: string;
  host?: string;
  machine?: string;
  thread?: string;
}

interface TerminalListOptions
  extends TerminalJsonOptions, TerminalScopeOptions {}

interface TerminalStartOptions
  extends TerminalJsonOptions, TerminalScopeOptions, CommandAdmissionOptions {
  attach?: boolean;
  resume?: string;
  command?: string;
  cols?: string;
  rows?: string;
  title?: string;
}

interface TerminalSendOptions extends TerminalJsonOptions {
  enter?: boolean;
  stdin?: boolean;
  text?: string;
}

interface TerminalResizeOptions extends TerminalJsonOptions {
  cols: string;
  rows: string;
}

interface TerminalOutputOptions extends TerminalJsonOptions {
  cursor?: boolean;
  limitChunks?: string;
  sinceSeq?: string;
  tailBytes?: string;
}

interface TerminalWaitOptions extends TerminalOutputOptions {
  contains?: string;
  exit?: boolean;
  fromStart?: boolean;
  pollInterval?: string;
  regex?: string;
  timeout?: string;
}

interface TerminalCloseOptions extends TerminalJsonOptions {
  ifClean?: boolean;
}

type TerminalStartResolution =
  | { mode: "shell" }
  | { mode: "command"; command: string }
  | { mode: "argv"; argv: string[] };

interface CommandAdmissionOptions {
  admission?: string;
  operationId?: string;
}

function addCommandAdmissionOptions(command: Command): Command {
  return command
    .option(
      "--admission <mode>",
      "Queue a bounded argv command on this machine (shared or exclusive)",
    )
    .option(
      "--operation-id <uuid>",
      "Required with --admission. Reuse this UUID for retries of the same request.",
    );
}

function resolveCommandAdmission(
  opts: CommandAdmissionOptions,
  start: TerminalStartResolution,
) {
  if (opts.admission === undefined && opts.operationId === undefined)
    return undefined;

  const admission = terminalAdmissionSchema.safeParse({
    mode: opts.admission,
    operationId: opts.operationId,
  });

  if (!admission.success)
    throw new CliUsageError({
      code: "invalid_value",
      message:
        "Provide --admission shared or exclusive together with --operation-id <uuid>.",
      hint: "Reuse the same UUID when retrying the same request.",
    });

  if (start.mode !== "argv")
    throw new CliUsageError({
      code: "invalid_value",
      message: "--admission requires an argv command.",
      hint: "Pass the executable and its arguments after --.",
    });

  return admission.data;
}

interface RunOptions extends CommandAdmissionOptions {
  requestAccess: boolean;
  source?: string;
  machine: string;
  environment?: string;
}

async function resolveRunScope(
  sdk: ReturnType<typeof createCliOmnyoSdk>,
  opts: RunOptions,
) {
  const projectId = resolveContextProjectId();

  if (!projectId) throw new Error("Run this command from an Omnyo project.");

  if (opts.source !== undefined && opts.environment !== undefined)
    throw new Error("Choose either --source or --environment.");

  const [hosts, currentProject, selected] = await Promise.all([
    sdk.hosts.list({ includeCreating: true }),
    sdk.projects.get({ projectId }),
    opts.environment === undefined
      ? undefined
      : sdk.environments.get({ environmentId: opts.environment }),
  ]);

  const hostId = resolveMachineId(hosts, opts.machine);
  const host = hosts.find((h) => h.id === hostId);

  if (
    host?.status !== "connected" ||
    host.availability !== "available" ||
    !host.executionEnabled
  )
    throw new Error("Machine is unavailable for execution: " + opts.machine);

  if (selected?.id !== opts.environment)
    throw new Error("No matching ready checkout on " + opts.machine);

  const targetProjectId = selected?.projectId ?? projectId;

  if (targetProjectId !== projectId && !resolveContextThreadId())
    throw new Error("Run commands in another project from an Omnyo chat.");

  const project =
    targetProjectId === projectId
      ? currentProject
      : await sdk.projects.get({ projectId: targetProjectId });

  if (
    project.id !== targetProjectId ||
    !project.sources.some((source) => source.hostId === hostId)
  )
    throw new Error("No project source on " + opts.machine);

  if (opts.source !== undefined) {
    const source = currentProject.sources.find(
      (item) =>
        item.id === opts.source &&
        item.hostId === hostId &&
        item.type === "local_path",
    );

    if (!source?.path || currentProject.id !== projectId)
      throw new Error("No matching project source on " + opts.machine);

    return { kind: "host_path", hostId, cwd: source.path } as const;
  }

  const matches = selected
    ? [selected]
    : await sdk.environments.list({
        projectId,
        hostId,
        status: "ready",
      });

  const [env] = matches;

  if (
    !env ||
    env.status !== "ready" ||
    !env.path ||
    env.projectId !== targetProjectId ||
    env.hostId !== hostId
  )
    throw new Error("No matching ready checkout on " + opts.machine);

  if (matches.length > 1)
    throw new Error(
      "Select a checkout with --environment <id>: " +
        matches.map((e) => e.id + " (" + e.path + ")").join(", "),
    );

  return { kind: "environment", environmentId: env.id } as const;
}

export function registerRunCommand(
  program: Command,
  getUrl: () => string,
): void {
  addCommandAdmissionOptions(program.command("run <argv...>"))
    .description(
      "Run one command in a ready checkout or registered source and print its output",
    )
    .requiredOption("--machine <id-or-name>", "Execution machine")
    .option(
      "--no-request-access",
      "Use existing machine access only. Fail without requesting approval.",
    )
    .option(
      "--source <id>",
      "Use this project’s registered folder on the selected machine without a checkout.",
    )
    .option(
      "--environment <id>",
      "Select a checkout on the named machine. Chats can select another project with permission. Defaults to the current project.",
    )
    .action(
      action(async (argv: string[], opts: RunOptions) => {
        const start = { mode: "argv", argv } as const;
        const admission = resolveCommandAdmission(opts, start);

        const sdk = createCliOmnyoSdk(getUrl(), {
          requestAccess: opts.requestAccess,
        });

        const scope = await resolveRunScope(sdk, opts);

        const session = await sdk.terminals.create({
          admission,
          cols: DEFAULT_COLS,
          rows: DEFAULT_ROWS,
          scope,
          start,
        });

        const { id: terminalId } = session;

        if (admission)
          console.error(`Terminal ${terminalId} (${session.status})`);

        const result = await waitForTerminal({
          sdk,
          terminalId,
          opts: { exit: true, fromStart: true },
          stream: true,
        });

        if (result.exitCode === null)
          throw new Error(
            "Command ended without an exit code in terminal " + terminalId,
          );
        process.exitCode = result.exitCode;
      }),
    );
}

export function registerTerminalCommands(
  program: Command,
  getUrl: () => string,
): void {
  const terminal = program
    .command("terminal")
    .description(
      "Manage terminal sessions across threads, environments, and machines",
    );

  addTerminalScopeOptions(
    terminal
      .command("list")
      .description("List terminal sessions in exactly one scope")
      .option("--json", "Print machine-readable JSON output"),
  ).action(
    action(async (opts: TerminalListOptions) => {
      const sdk = createCliOmnyoSdk(getUrl());

      const result = await sdk.terminals.list({
        scope: await resolveTerminalListScope(opts, getUrl()),
      });

      if (outputJson(opts, result)) return;
      printTerminalTable(result.sessions);
    }),
  );

  addTerminalScopeOptions(
    addCommandAdmissionOptions(terminal.command("create [command...]"))
      .alias("start")
      .description("Create a terminal session in exactly one scope")
      .option("--title <title>", "Terminal title")
      .option(
        "--command <command>",
        "Command to run instead of an interactive shell",
      )
      .option("--cols <n>", "Initial terminal columns")
      .option("--rows <n>", "Initial terminal rows")
      .option("--attach", "Attach after creating")
      .option(
        "--resume <step>",
        "Legacy providers only. On enabled chats use the returned handle with yieldUntil.",
      )
      .option("--json", "Print machine-readable JSON output"),
  ).action(
    action(async (commandParts: string[], opts: TerminalStartOptions) => {
      const sdk = createCliOmnyoSdk(getUrl());

      const resolvedStart = resolveTerminalStart({
        commandOption: opts.command,
        commandParts,
      });

      const admission = resolveCommandAdmission(opts, resolvedStart);

      if (admission && opts.attach)
        throw new CliUsageError({
          code: "invalid_value",
          message: "--attach is unavailable with --admission.",
          hint: "Use the returned terminal ID after the command starts.",
        });

      const scope = await resolveTerminalCreateScope(opts, getUrl());

      if (opts.resume !== undefined) {
        if (
          scope.kind !== "thread" ||
          scope.threadId !== resolveContextThreadId() ||
          resolvedStart.mode === "shell" ||
          opts.attach
        )
          throw new Error(
            "--resume requires a command in this chat with --thread and without --attach.",
          );

        if (
          !inboxWaitRegisterRequestSchema.shape.resume.safeParse(opts.resume)
            .success
        )
          throw new Error("--resume requires 1 to 2000 characters.");
      }

      const explicit =
        scope.kind === "thread" &&
        resolvedStart.mode !== "shell" &&
        (await agentUsesExplicitWaits(sdk, scope.threadId));

      if (explicit && opts.resume !== undefined)
        throw new CliUsageError({
          code: "invalid_value",
          message:
            "--resume is unavailable in this chat. No terminal was created.",
          hint: "Start the command without --resume. Pass its handle to yieldUntil when independent work is finished.",
        });

      const session = await sdk.terminals.create({
        admission,
        cols: parsePositiveInteger(opts.cols, DEFAULT_COLS, "--cols"),
        rows: parsePositiveInteger(opts.rows, DEFAULT_ROWS, "--rows"),
        ...(explicit ? { explicitWaitVersion: 1 } : {}),
        scope,
        title: opts.title,
        start: resolvedStart,
      });

      if (opts.resume !== undefined && scope.kind === "thread") {
        const key = INBOX_TERMINAL_EXIT_EVENT_PREFIX + session.id;

        const registration = await sdk.experimental_inbox
          .registerWait({
            threadId: scope.threadId,
            wait: waitRegistration({
              chat: [],
              event: [key],
              for: "Command terminal " + session.id + " exits",
              resume: opts.resume,
            }),
          })
          .catch((error: unknown) => {
            throw new CliExitError(
              "Created terminal " +
                session.id +
                " but could not confirm its exit wait. " +
                (error instanceof Error ? error.message : String(error)),
              1,
              {
                code: "terminal_wait_unconfirmed",
                hint:
                  "Do not launch it again. Check omnyo wait list --self and register " +
                  key +
                  " only if missing.",
              },
            );
          });

        if (!outputJson(opts, { session, ...registration }))
          console.log(
            "Created terminal " +
              session.id +
              " with exit wait " +
              registration.wait.id +
              " (" +
              registration.wait.status +
              ").",
          );

        return;
      }

      const handle = explicit
        ? { kind: "terminal", id: session.id }
        : undefined;

      if (outputJson(opts, handle ? { ...session, handle } : session)) return;
      console.log(`Created terminal ${session.id} (${session.title})`);

      if (handle) console.log(`Handle: ${JSON.stringify(handle)}`);

      if (opts.attach) {
        await attachTerminal({
          baseUrl: getUrl(),
          terminalId: session.id,
        });
      }
    }),
  );

  terminal
    .command("show <terminalId>")
    .description("Show a terminal session")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalJsonOptions) => {
        const session = await createCliOmnyoSdk(getUrl()).terminals.get({
          terminalId,
        });

        if (outputJson(opts, session)) return;
        console.log(JSON.stringify(session, null, 2));
      }),
    );

  terminal
    .command("foreground <terminalId>")
    .description("Show the command running in a terminal, if any")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalJsonOptions) => {
        const foreground = await createCliOmnyoSdk(
          getUrl(),
        ).terminals.foreground({ terminalId });

        if (outputJson(opts, foreground)) return;
        console.log(formatTerminalForeground(foreground));
      }),
    );

  terminal
    .command("attach <terminalId>")
    .description("Attach to a running terminal session")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalJsonOptions) => {
        if (opts.json) {
          const session = await createCliOmnyoSdk(getUrl()).terminals.get({
            terminalId,
          });

          outputJson(opts, session);

          return;
        }

        await attachTerminal({
          baseUrl: getUrl(),
          terminalId,
        });
      }),
    );

  terminal
    .command("send <terminalId>")
    .description("Send input to a terminal session")
    .option("--text <text>", "Text to send")
    .option("--stdin", "Read bytes from stdin")
    .option("--enter", "Press Enter after the text")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalSendOptions) => {
        const data = await resolveSendData(opts);
        const sdk = createCliOmnyoSdk(getUrl());
        let session: TerminalSession | null = null;

        for (const chunk of chunkTerminalInput(data)) {
          session = await sdk.terminals.input({
            terminalId,
            dataBase64: chunk.toString("base64"),
          });
        }

        if (session === null) {
          throw new CliExitError("Terminal input cannot be empty", 1);
        }

        if (outputJson(opts, session)) return;
        console.log(`Sent input to terminal ${terminalId}`);
      }),
    );

  terminal
    .command("resize <terminalId>")
    .description("Resize a terminal session")
    .requiredOption("--cols <n>", "Terminal columns")
    .requiredOption("--rows <n>", "Terminal rows")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalResizeOptions) => {
        const sdk = createCliOmnyoSdk(getUrl());

        const session = await sdk.terminals.resize({
          terminalId,
          cols: parseRequiredPositiveInteger(opts.cols, "--cols"),
          rows: parseRequiredPositiveInteger(opts.rows, "--rows"),
        });

        if (outputJson(opts, session)) return;
        console.log(
          `Resized terminal ${terminalId} to ${session.cols}x${session.rows}`,
        );
      }),
    );

  terminal
    .command("output <terminalId>")
    .alias("read")
    .description("Print terminal output from daemon scrollback")
    .option("--since-seq <n>", "Only output chunks from this sequence")
    .option("--cursor", "Report truncation and the next --since-seq on stderr")
    .option("--tail-bytes <n>", "Bound output to the latest N bytes")
    .option("--limit-chunks <n>", "Bound output to the latest N chunks")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalOutputOptions) => {
        const sdk = createCliOmnyoSdk(getUrl());

        const output = await sdk.terminals.output({
          terminalId,
          ...terminalOutputQuery(opts),
        });

        if (outputJson(opts, output)) return;
        writeOutputChunks(output.chunks);

        if (opts.cursor) {
          if (output.truncated)
            console.error(
              "Earlier output omitted. Inspect retained scrollback before continuing.",
            );
          console.error("Next output: --since-seq " + output.nextSeq);
        }

        if (output.status === "exited") {
          console.error(describeTerminalExit(terminalId, output.exitCode));
        }
      }),
    );

  terminal
    .command("wait <terminalId>")
    .description("Wait for terminal output or exit")
    .option(
      "--contains <text>",
      "Wait until output contains text, ignoring terminal escapes",
    )
    .option(
      "--regex <pattern>",
      "Wait until output matches a regular expression, ignoring terminal escapes",
    )
    .option("--exit", "Wait until the terminal exits")
    .option("--from-start", "Include existing scrollback from sequence 0")
    .option("--timeout <duration>", `Timeout as ${durationHelp("s")}`, "30s")
    .option(
      "--poll-interval <duration>",
      `Polling interval as ${durationHelp("ms")}`,
      "500ms",
    )
    .option("--tail-bytes <n>", "Bound each output poll to N bytes")
    .option("--limit-chunks <n>", "Bound each output poll to N chunks")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalWaitOptions) => {
        const result = await waitForTerminal({
          sdk: createCliOmnyoSdk(getUrl()),
          opts,
          terminalId,
        });

        if (outputJson(opts, result)) return;
        console.log(
          result.matched === "exit"
            ? describeTerminalExit(terminalId, result.exitCode)
            : `Terminal ${terminalId} matched ${result.matched}`,
        );
      }),
    );

  terminal
    .command("rename <terminalId> <title>")
    .description("Rename a terminal session")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          terminalId: string,
          title: string,
          opts: TerminalJsonOptions,
        ) => {
          const session = await createCliOmnyoSdk(getUrl()).terminals.rename({
            terminalId,
            title,
          });

          if (outputJson(opts, session)) return;
          console.log(`Renamed terminal ${terminalId} to ${session.title}`);
        },
      ),
    );

  terminal
    .command("restart <terminalId>")
    .description("Replace a terminal with a shell in the same scope")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalJsonOptions) => {
        const session = await createCliOmnyoSdk(getUrl()).terminals.restart({
          terminalId,
        });

        if (outputJson(opts, session)) return;
        console.log(`Restarted terminal ${terminalId} as ${session.id}`);
      }),
    );

  terminal
    .command("close <terminalId>")
    .alias("stop")
    .description("Close a terminal session")
    .option("--if-clean", "Only close if no user input was sent")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (terminalId: string, opts: TerminalCloseOptions) => {
        const session = await createCliOmnyoSdk(getUrl()).terminals.close({
          terminalId,
          mode: opts.ifClean ? "if-clean" : "force",
        });

        if (outputJson(opts, session)) return;
        console.log(`Closed terminal ${terminalId}`);
      }),
    );

  for (const command of terminal.commands) {
    const targetsTerminalId = command.registeredArguments.some(
      (argument) => argument.name() === "terminalId",
    );

    if (targetsTerminalId) acceptRedundantTerminalScopeOptions(command);
  }
}

function formatTerminalForeground(
  foreground: TerminalForegroundResult,
): string {
  switch (foreground.state) {
    case "idle":
      return "Idle at the shell prompt";
    case "busy":
      return `Running: ${foreground.command ?? "a command"}`;
    case "unknown":
      return "Unknown: this computer cannot report the running command";
  }
}

function acceptRedundantTerminalScopeOptions(command: Command): void {
  for (const flags of [
    "--thread <id>",
    "--environment <id>",
    "--machine <id-or-name>",
    "--host <id-or-name>",
  ]) {
    command.addOption(new Option(flags).hideHelp());
  }
}

function addTerminalScopeOptions(command: Command): Command {
  return command
    .option("--thread <id>", "Thread-scoped terminal")
    .option("--environment <id>", "Environment-scoped terminal")
    .option("--machine <id-or-name>", "Machine-scoped terminal")
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--cwd <path>", "Working directory for --machine or --host");
}

async function resolveTerminalListScope(
  opts: TerminalScopeOptions,
  serverUrl: string,
): Promise<TerminalListScope> {
  const machine = resolveTerminalMachineSelector(opts);
  assertExactlyOneTerminalScope({
    environment: opts.environment,
    machine,
    thread: opts.thread,
  });

  if (opts.cwd !== undefined && machine === undefined) {
    throw new Error("--cwd can only be used with --machine or --host.");
  }

  if (opts.thread !== undefined) {
    return { kind: "thread", threadId: opts.thread };
  }

  if (opts.environment !== undefined) {
    return { kind: "environment", environmentId: opts.environment };
  }

  return {
    kind: "host_path",
    hostId: await resolveMachineHostId({
      serverUrl,
      target: machine ?? "",
    }),
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
  };
}

async function resolveTerminalCreateScope(
  opts: TerminalScopeOptions,
  serverUrl: string,
): Promise<TerminalCreateScope> {
  const scope = await resolveTerminalListScope(opts, serverUrl);

  if (scope.kind !== "host_path") return scope;

  return { ...scope, cwd: scope.cwd ?? null };
}

function resolveTerminalMachineSelector(
  opts: TerminalScopeOptions,
): string | undefined {
  return resolveMachineTargetOption({
    machine: opts.machine,
    host: opts.host,
  });
}

function assertExactlyOneTerminalScope(args: {
  environment?: string;
  machine?: string;
  thread?: string;
}): void {
  const count = [args.thread, args.environment, args.machine].filter(
    (value) => value !== undefined,
  ).length;

  if (count !== 1) {
    throw new CliUsageError({
      code: count === 0 ? "missing_required" : "invalid_value",
      hint: count === 0 ? terminalScopeHint() : null,
      message:
        "Provide exactly one terminal scope: --thread, --environment, or --machine/--host.",
    });
  }
}

function resolveTerminalStart(args: {
  commandOption?: string;
  commandParts: readonly string[];
}): TerminalStartResolution {
  if (args.commandOption !== undefined && args.commandParts.length > 0) {
    throw new Error(
      "Provide either --command or positional command args, not both",
    );
  }

  if (args.commandOption !== undefined) {
    const command = args.commandOption.trim();

    if (command.length === 0) {
      throw new Error("--command must not be empty");
    }

    return { mode: "command", command };
  }

  if (args.commandParts.length > 0) {
    return { mode: "argv", argv: [...args.commandParts] };
  }

  return { mode: "shell" };
}

function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
  label: string,
): number {
  if (value === undefined) return fallback;

  return parseRequiredPositiveInteger(value, label);
}

function parseRequiredPositiveInteger(value: string, label: string): number {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== value) {
    throw new Error(`${label} must be a positive integer`);
  }

  return parsed;
}

export async function resolveSendData(
  opts: TerminalSendOptions,
  stdin: NodeJS.ReadableStream = process.stdin,
): Promise<Buffer> {
  if (opts.text !== undefined && opts.stdin) {
    throw new Error("Provide only one of --text or --stdin");
  }

  if (opts.text === undefined && !opts.stdin) {
    throw new Error("Provide one of --text or --stdin");
  }

  const baseData =
    opts.text !== undefined
      ? Buffer.from(opts.text, "utf8")
      : await new Promise<Buffer>((resolve, reject) => {
          const chunks: Buffer[] = [];
          stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
          stdin.on("error", reject);
          stdin.on("end", () => resolve(Buffer.concat(chunks)));
        });

  return opts.enter
    ? Buffer.concat([baseData, Buffer.from("\r", "utf8")])
    : baseData;
}

function terminalOutputQuery(opts: TerminalOutputOptions) {
  return {
    ...(opts.sinceSeq !== undefined
      ? { sinceSeq: parseNonNegativeInteger(opts.sinceSeq, "--since-seq") }
      : {}),
    ...(opts.tailBytes !== undefined
      ? {
          tailBytes: parseRequiredPositiveInteger(
            opts.tailBytes,
            "--tail-bytes",
          ),
        }
      : {}),
    ...(opts.limitChunks !== undefined
      ? {
          limitChunks: parseRequiredPositiveInteger(
            opts.limitChunks,
            "--limit-chunks",
          ),
        }
      : {}),
  };
}

function parseNonNegativeInteger(value: string, label: string): number {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isFinite(parsed) || parsed < 0 || String(parsed) !== value) {
    throw new Error(`${label} must be a non-negative integer`);
  }

  return parsed;
}

function printTerminalTable(sessions: TerminalSession[]): void {
  if (sessions.length === 0) {
    console.log("No terminal sessions found");

    return;
  }

  const rows = sessions.map((session) => [
    session.id,
    session.title,
    session.status,
    `${session.cols}x${session.rows}`,
  ]);

  printBorderlessTable(
    {
      head: ["ID", "Title", "Status", "Size"],
      colWidths: columnWidths(rows, [12, 24, 14, 10]),
    },
    rows,
  );
}

function writeOutputChunks(
  chunks: readonly { dataBase64: string; seq: number }[],
): void {
  for (const chunk of chunks) {
    process.stdout.write(Buffer.from(chunk.dataBase64, "base64"));
  }
}

function terminalWebsocketUrl(args: {
  baseUrl: string;
  terminalId: string;
}): string {
  const url = new URL(args.baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}/ws/terminals/${encodeURIComponent(
    args.terminalId,
  )}`;
  url.search = "";
  url.hash = "";

  return url.href;
}

async function attachTerminal(args: {
  baseUrl: string;
  terminalId: string;
}): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Attach requires an interactive terminal");
  }

  const socket = createNodeWebsocketFactory({
    headers: resolveCliCallerHeaders(args.baseUrl),
  })(
    terminalWebsocketUrl({
      baseUrl: args.baseUrl,
      terminalId: args.terminalId,
    }),
  );

  let detachPrefix = false;
  const previousRawMode = process.stdin.isRaw;

  const onInput = (chunk: Buffer) => {
    if (chunk.length === 1 && chunk[0] === 0x02) {
      detachPrefix = true;

      return;
    }

    if (detachPrefix) {
      detachPrefix = false;

      if (chunk.length === 1 && chunk[0] === 0x64) {
        socket.close();

        return;
      }

      sendTerminalInput(socket, Buffer.from([0x02]));
    }

    sendTerminalInput(socket, chunk);
  };

  const onResize = () => {
    socket.send(
      JSON.stringify({
        type: "resize",
        cols: process.stdout.columns || DEFAULT_COLS,
        rows: process.stdout.rows || DEFAULT_ROWS,
      }),
    );
  };

  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      onResize();
    };

    socket.onerror = () => reject(new Error("Terminal websocket failed"));
    socket.onclose = () => resolve();
    socket.onmessage = (event) => {
      const message = terminalServerMessageSchema.parse(
        JSON.parse(String(event.data)),
      );

      switch (message.type) {
        case "attached":
        case "pong":
        case "session-updated":
          return;
        case "output":
          process.stdout.write(Buffer.from(message.chunk.dataBase64, "base64"));

          return;
        case "exited":
          socket.close();

          return;
        case "error":
          reject(new Error(message.message));

          return;
      }
    };

    process.stdin.on("data", onInput);
    process.stdout.on("resize", onResize);
  }).finally(() => {
    process.stdin.off("data", onInput);
    process.stdout.off("resize", onResize);
    process.stdin.setRawMode(previousRawMode);
    process.stdin.pause();
  });
}

function chunkTerminalInput(data: Buffer): Buffer[] {
  const chunks: Buffer[] = [];

  for (
    let offset = 0;
    offset < data.byteLength;
    offset += TERMINAL_DATA_MAX_BYTES
  ) {
    chunks.push(
      data.subarray(
        offset,
        Math.min(offset + TERMINAL_DATA_MAX_BYTES, data.byteLength),
      ),
    );
  }

  return chunks;
}

function sendTerminalInput(socket: { send(data: string): void }, data: Buffer) {
  for (const chunk of chunkTerminalInput(data)) {
    socket.send(
      JSON.stringify({
        type: "input",
        dataBase64: chunk.toString("base64"),
      }),
    );
  }
}

const TERMINAL_WAIT_MATCH_WINDOW_CHARS = 256 * 1024;

const TERMINAL_WAIT_EXIT_TAIL_CHARS = 2000;

interface TerminalWaitResult {
  exitCode: number | null;
  matched: string;
  nextSeq: number;
  terminalId: string;
}

function describeTerminalExit(
  terminalId: string,
  exitCode: number | null,
): string {
  return exitCode === null
    ? `Terminal ${terminalId} exited`
    : `Terminal ${terminalId} exited with code ${exitCode}`;
}

function decodeChunks(chunks: readonly { dataBase64: string }[]): string {
  return chunks
    .map((chunk) => Buffer.from(chunk.dataBase64, "base64").toString("utf8"))
    .join("");
}

async function waitForTerminal(args: {
  stream?: boolean;
  sdk: ReturnType<typeof createCliOmnyoSdk>;
  opts: TerminalWaitOptions;
  terminalId: string;
}): Promise<TerminalWaitResult> {
  const hasContains = args.opts.contains !== undefined;
  const hasRegex = args.opts.regex !== undefined;
  const hasExit = args.opts.exit === true;

  if ([hasContains, hasRegex, hasExit].filter(Boolean).length !== 1) {
    throw new CliUsageError({
      code: "missing_required",
      hint: `For example: omnyo terminal wait ${args.terminalId} --exit, or --contains "ready".`,
      message: "Provide exactly one of --contains, --regex, or --exit",
    });
  }

  const { sdk } = args;

  const timeoutMs = parseDurationMs({
    allowZero: false,
    defaultUnit: "s",
    label: "--timeout",
    value: args.opts.timeout ?? "30s",
  });

  const pollIntervalMs = parseDurationMs({
    allowZero: false,
    defaultUnit: "ms",
    label: "--poll-interval",
    value: args.opts.pollInterval ?? "500ms",
  });

  const deadline = Date.now() + timeoutMs;
  let nextSeq = args.opts.fromStart ? 0 : undefined;

  const regex =
    args.opts.regex === undefined ? null : new RegExp(args.opts.regex, "u");

  if (!hasExit && nextSeq === undefined) {
    const currentOutput = await sdk.terminals.output({
      terminalId: args.terminalId,
      limitChunks: 1,
      tailBytes: 1,
    });

    if (currentOutput.status === "exited") {
      throw new CliExitError(
        `${describeTerminalExit(args.terminalId, currentOutput.exitCode)} before this wait started, so no new output will arrive.`,
        TERMINAL_WAIT_TIMEOUT_EXIT_CODE,
        {
          code: "terminal_exited",
          hint: `Match its existing output with --from-start, or read it with \`omnyo terminal output ${args.terminalId}\`.`,
        },
      );
    }

    nextSeq = currentOutput.nextSeq;
  }

  let seen = "";

  while (Date.now() <= deadline) {
    if (hasExit) {
      const terminalId = args.terminalId;

      const session = args.stream
        ? await sdk.terminals.output({ terminalId, sinceSeq: nextSeq ?? 0 })
        : await sdk.terminals.get({ terminalId });

      if ("chunks" in session) {
        if (session.truncated)
          console.error("Output truncated for terminal " + terminalId);
        writeOutputChunks(session.chunks);
        nextSeq = session.nextSeq;
      }

      if (session.status === "exited") {
        return {
          exitCode: session.exitCode,
          matched: "exit",
          nextSeq: nextSeq ?? 0,
          terminalId: args.terminalId,
        };
      }

      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      continue;
    }

    const output = await sdk.terminals.output({
      terminalId: args.terminalId,
      ...terminalOutputQuery(args.opts),
      ...(nextSeq !== undefined ? { sinceSeq: nextSeq } : {}),
    });

    nextSeq = output.nextSeq;

    const searched = `${seen}${decodeChunks(output.chunks)}`;
    seen = searched.slice(-TERMINAL_WAIT_MATCH_WINDOW_CHARS);

    const plainText = stripVTControlCharacters(searched);

    if (
      args.opts.contains !== undefined &&
      plainText.includes(args.opts.contains)
    ) {
      return {
        exitCode: output.exitCode,
        matched: args.opts.contains,
        nextSeq,
        terminalId: args.terminalId,
      };
    }

    if (regex && regex.test(plainText)) {
      return {
        exitCode: output.exitCode,
        matched: args.opts.regex ?? "",
        nextSeq,
        terminalId: args.terminalId,
      };
    }

    if (output.status === "exited") {
      const tail = seen.slice(-TERMINAL_WAIT_EXIT_TAIL_CHARS).trimEnd();
      throw new CliExitError(
        `${describeTerminalExit(args.terminalId, output.exitCode)} before the requested output matched`,
        TERMINAL_WAIT_TIMEOUT_EXIT_CODE,
        {
          code: "terminal_exited",
          hint:
            tail.length === 0
              ? `It printed nothing after this wait started. Read everything with \`omnyo terminal output ${args.terminalId}\`.`
              : `Last output:\n${tail}`,
        },
      );
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  throw new CliExitError(
    `Timed out waiting for terminal ${args.terminalId}`,
    TERMINAL_WAIT_TIMEOUT_EXIT_CODE,
    {
      code: "timeout",
      hint: `Check the original job with \`omnyo terminal output ${args.terminalId} --json\`. Inspect its status, exit code and retained output. Do not relaunch it to recover a wait.`,
    },
  );
}
