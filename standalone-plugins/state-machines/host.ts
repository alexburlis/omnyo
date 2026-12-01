import { fileURLToPath } from "node:url";
import { experimental_defineHostEntry, type ExperimentalHostRpcContext } from "@omnyo/plugin-sdk";
import { assertNever } from "./src/assert-never.js";
import { hostContract } from "./src/contracts/host.js";
import { CommandHost } from "./src/host/commands.js";
import { runSupervisor } from "./src/host/supervisor.js";

if (process.argv[2] === "--state-machine-command") {
  const directory = process.argv[3];

  if (!directory) throw new Error("Missing invocation directory");
  await runSupervisor(directory);
}

export type RetainHandle = ReturnType<ExperimentalHostRpcContext["experimental_retainWorker"]>;

export interface HostCommandsPort {
  readonly activeCount: number;
  dispose(): Promise<void>;
}

export type HostWorkerLifecycle<Commands extends HostCommandsPort = CommandHost> =
  | { kind: "uninitialized" }
  | { kind: "idle"; commands: Commands }
  | { kind: "retained"; commands: Commands; retain: RetainHandle; pendingSubmits: number }
  | { kind: "disposed" };

export type HostWorkerContext = Pick<
  ExperimentalHostRpcContext,
  "lifecycle" | "experimental_paths" | "experimental_retainWorker"
>;

export class HostWorkerController<Commands extends HostCommandsPort = CommandHost> {
  private state: HostWorkerLifecycle<Commands> = { kind: "uninitialized" };

  constructor(
    private readonly createCommands: (context: HostWorkerContext, onIdle: () => void) => Commands,
  ) {}

  get current(): HostWorkerLifecycle<Commands> {
    return this.state;
  }

  ensure(context: HostWorkerContext): Commands {
    switch (this.state.kind) {
      case "uninitialized": {
        const commands = this.createCommands(context, () => this.onIdle());
        this.state = { kind: "idle", commands };
        context.lifecycle.signal.addEventListener(
          "abort",
          () => {
            void this.dispose();
          },
          { once: true },
        );

        return commands;
      }

      case "idle":
      case "retained":
        return this.state.commands;
      case "disposed":
        throw new Error("Host worker has been disposed");
      default:
        return assertNever(this.state);
    }
  }

  beginSubmit(context: HostWorkerContext): Commands {
    this.ensure(context);

    switch (this.state.kind) {
      case "idle": {
        const retain = context.experimental_retainWorker();
        const commands = this.state.commands;
        this.state = { kind: "retained", commands, retain, pendingSubmits: 1 };

        return commands;
      }

      case "retained": {
        this.state = {
          ...this.state,
          pendingSubmits: this.state.pendingSubmits + 1,
        };

        return this.state.commands;
      }

      case "uninitialized":
      case "disposed":
        throw new Error("Host worker is not available");
      default:
        return assertNever(this.state);
    }
  }

  endSubmit(): void {
    switch (this.state.kind) {
      case "retained": {
        const pendingSubmits = Math.max(0, this.state.pendingSubmits - 1);

        if (pendingSubmits === 0 && this.state.commands.activeCount === 0) {
          this.state.retain.dispose();
          this.state = { kind: "idle", commands: this.state.commands };
        } else {
          this.state = { ...this.state, pendingSubmits };
        }

        return;
      }

      case "uninitialized":
      case "idle":
      case "disposed":
        return;
      default:
        assertNever(this.state);
    }
  }

  onIdle(): void {
    switch (this.state.kind) {
      case "retained":
        if (this.state.pendingSubmits === 0 && this.state.commands.activeCount === 0) {
          this.state.retain.dispose();
          this.state = { kind: "idle", commands: this.state.commands };
        }

        return;
      case "uninitialized":
      case "idle":
      case "disposed":
        return;
      default:
        assertNever(this.state);
    }
  }

  async dispose(): Promise<void> {
    switch (this.state.kind) {
      case "uninitialized":
      case "disposed":
        this.state = { kind: "disposed" };

        return;
      case "idle": {
        const { commands } = this.state;
        this.state = { kind: "disposed" };
        await commands.dispose();

        return;
      }

      case "retained": {
        const { commands, retain } = this.state;
        this.state = { kind: "disposed" };
        await commands.dispose();
        retain.dispose();

        return;
      }

      default:
        assertNever(this.state);
    }
  }
}

const runtimePath = fileURLToPath(import.meta.url);

const controller = new HostWorkerController(
  (context, onIdle) => new CommandHost(context.experimental_paths.dataDir, runtimePath, onIdle),
);

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    submitInvocation: async (input, context) => {
      const instance = controller.beginSubmit(context);

      try {
        return await instance.submit(input);
      } finally {
        controller.endSubmit();
      }
    },
    inspectInvocation: (input, context) =>
      controller.ensure(context).inspect(input.attemptId, input.specHash),
    cancelInvocation: (input, context) =>
      controller.ensure(context).cancel(input.attemptId, input.specHash),
    ackInvocation: (input, context) =>
      controller.ensure(context).acknowledge(input.attemptId, input.specHash),
    readInvocationLog: async (input, context) => {
      const instance = controller.ensure(context);
      await instance.inspect(input.attemptId, input.specHash);

      return instance.log(input.attemptId, input.cursor, input.limit);
    },
  },
  dispose: () => controller.dispose(),
});
