import type { ChildProcess } from "node:child_process";
import { assertNever } from "../assert-never.js";
import type { CommandReceipt } from "../contracts/host.js";

export type SupervisorChild = Pick<ChildProcess, "exitCode">;

export interface ReceiptWritePayload {
  status: CommandReceipt["status"];
  exitCode: number | null;
  detail: string | null;
  finishedAt: number | null;
  bytes: number;
}

export class ReceiptWriteQueue {
  private inFlight: Promise<void> | null = null;
  private pending: ReceiptWritePayload | null = null;

  constructor(private readonly writer: (payload: ReceiptWritePayload) => Promise<void>) {}

  enqueue(payload: ReceiptWritePayload): Promise<void> {
    this.pending = payload;

    if (this.inFlight !== null) return this.inFlight;

    const drain = (async () => {
      try {
        while (this.pending !== null) {
          const next = this.pending;
          this.pending = null;
          await this.writer(next);
        }
      } finally {
        this.inFlight = null;
      }
    })();

    this.inFlight = drain;

    return drain;
  }

  async flush(): Promise<void> {
    while (this.inFlight !== null) await this.inFlight;
  }
}

export type SupervisorState =
  | { kind: "starting" }
  | { kind: "cancelled-before-spawn"; status: CommandReceipt["status"]; reason: string }
  | { kind: "running"; child: SupervisorChild; deadlineTimer: ReturnType<typeof setTimeout> }
  | {
      kind: "stopping";
      child: SupervisorChild;
      status: CommandReceipt["status"];
      reason: string;
      finalKill: ReturnType<typeof setTimeout>;
    }
  | {
      kind: "exited";
      status: CommandReceipt["status"];
      exitCode: number | null;
      reason: string | null;
    };

export interface SupervisorHooks {
  writeReceipt: (payload: ReceiptWritePayload) => Promise<void>;
  scheduleFinalKill: () => ReturnType<typeof setTimeout>;
  cancelTimer: (timer: ReturnType<typeof setTimeout>) => void;
  sendGroupSigterm: () => void;
  getBytes: () => number;
  now?: () => number;
}

export class SupervisorMachine {
  private state: SupervisorState = { kind: "starting" };
  private readonly queue: ReceiptWriteQueue;
  private readonly now: () => number;

  constructor(private readonly hooks: SupervisorHooks) {
    this.queue = new ReceiptWriteQueue(hooks.writeReceipt);
    this.now = hooks.now ?? Date.now;
  }

  get current(): SupervisorState {
    return this.state;
  }

  async writeInitial(): Promise<boolean> {
    if (this.state.kind !== "starting") return false;

    await this.queue.enqueue({
      status: "running",
      exitCode: null,
      detail: null,
      finishedAt: null,
      bytes: 0,
    });

    return this.state.kind === "starting";
  }

  markRunning(child: SupervisorChild, deadlineTimer: ReturnType<typeof setTimeout>): boolean {
    if (this.state.kind !== "starting") {
      this.hooks.cancelTimer(deadlineTimer);

      return false;
    }

    this.state = { kind: "running", child, deadlineTimer };

    return true;
  }

  async requestStop(status: CommandReceipt["status"], reason: string): Promise<void> {
    switch (this.state.kind) {
      case "starting":
        this.state = { kind: "cancelled-before-spawn", status, reason };
        await this.queue.enqueue({
          status,
          exitCode: null,
          detail: reason,
          finishedAt: this.now(),
          bytes: this.hooks.getBytes(),
        });

        return;

      case "running": {
        this.hooks.cancelTimer(this.state.deadlineTimer);
        const child = this.state.child;
        const finalKill = this.hooks.scheduleFinalKill();
        this.state = { kind: "stopping", child, status, reason, finalKill };

        await this.queue.enqueue({
          status,
          exitCode: child.exitCode ?? null,
          detail: reason,
          finishedAt: this.now(),
          bytes: this.hooks.getBytes(),
        });

        if (this.state.kind === "stopping") this.hooks.sendGroupSigterm();

        return;
      }

      case "cancelled-before-spawn":
      case "stopping":
      case "exited":
        return;

      default:
        assertNever(this.state);
    }
  }

  async handleClose(code: number | null): Promise<boolean> {
    switch (this.state.kind) {
      case "running": {
        this.hooks.cancelTimer(this.state.deadlineTimer);
        const status: CommandReceipt["status"] = code === 0 ? "succeeded" : "failed";
        this.state = { kind: "exited", status, exitCode: code, reason: null };

        await this.queue.enqueue({
          status,
          exitCode: code,
          detail: null,
          finishedAt: this.now(),
          bytes: this.hooks.getBytes(),
        });

        return true;
      }

      case "stopping": {
        this.hooks.cancelTimer(this.state.finalKill);
        const { status, reason } = this.state;
        this.state = { kind: "exited", status, exitCode: code, reason };

        await this.queue.enqueue({
          status,
          exitCode: code,
          detail: reason,
          finishedAt: this.now(),
          bytes: this.hooks.getBytes(),
        });

        return true;
      }

      case "starting":
      case "cancelled-before-spawn":
      case "exited":
        return false;

      default:
        return assertNever(this.state);
    }
  }

  async flush(): Promise<void> {
    await this.queue.flush();
  }
}
