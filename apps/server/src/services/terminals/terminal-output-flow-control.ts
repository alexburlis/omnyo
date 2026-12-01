import type { HostDaemonServerWsMessage } from "@omnyo/host-daemon-contract";

const DEFAULT_OUTPUT_ACK_STALL_MS = 3_000;

export type TerminalOutputFlowDaemonMessage = Extract<
  HostDaemonServerWsMessage,
  { type: "terminal.ack" | "terminal.stream" }
>;

export interface TerminalOutputFlowControlOptions {
  now?: () => number;
  sendDaemonMessage: (
    daemonSessionId: string,
    message: TerminalOutputFlowDaemonMessage,
  ) => void;
  stallMs?: number;
}

export interface TerminalOutputFlowClientState {
  acknowledgesOutput: boolean;
  nextSeq: number;
  visible: boolean;
}

type TerminalFlowClientState =
  | {
      kind: "non-acking";
      acknowledgedNextSeq: number;
      lastProgressAt: number;
      visible: boolean;
    }
  | {
      kind: "hidden";
      acknowledgedNextSeq: number;
      lastProgressAt: number;
    }
  | {
      kind: "governing";
      acknowledgedNextSeq: number;
      lastProgressAt: number;
    }
  | {
      kind: "stalled";
      acknowledgedNextSeq: number;
      lastProgressAt: number;
    };

type StallTimerState =
  | { kind: "idle" }
  | { kind: "armed"; fireAt: number; timeout: ReturnType<typeof setTimeout> };

interface TerminalOutputFlow {
  clients: Map<object, TerminalFlowClientState>;
  daemonSessionId: string | null;
  receivedNextSeq: number;
  sentAckNextSeq: number;
  stallTimer: StallTimerState;
}

export class TerminalOutputFlowControl {
  private readonly flows = new Map<string, TerminalOutputFlow>();
  private readonly now: () => number;
  private readonly stallMs: number;

  constructor(private readonly options: TerminalOutputFlowControlOptions) {
    this.now = options.now ?? Date.now;
    this.stallMs = options.stallMs ?? DEFAULT_OUTPUT_ACK_STALL_MS;
  }

  subscribe(
    terminalId: string,
    client: object,
    daemonSessionId: string | null,
  ): void {
    const flow = this.flows.get(terminalId) ?? {
      clients: new Map(),
      daemonSessionId: null,
      receivedNextSeq: 0,
      sentAckNextSeq: 0,
      stallTimer: { kind: "idle" },
    };

    this.flows.set(terminalId, flow);

    if (!flow.clients.has(client)) {
      flow.clients.set(client, {
        kind: "non-acking",
        acknowledgedNextSeq: 0,
        lastProgressAt: this.now(),
        visible: false,
      });
    }

    if (daemonSessionId !== null) {
      this.streamFrom(terminalId, flow, daemonSessionId);
    }

    this.update(terminalId, flow);
  }

  setClientState(
    terminalId: string,
    client: object,
    state: TerminalOutputFlowClientState,
  ): void {
    const flow = this.flows.get(terminalId);

    if (!flow?.clients.has(client)) {
      return;
    }

    const now = this.now();
    flow.receivedNextSeq = Math.max(flow.receivedNextSeq, state.nextSeq);
    flow.clients.set(
      client,
      !state.acknowledgesOutput
        ? {
            kind: "non-acking",
            acknowledgedNextSeq: state.nextSeq,
            lastProgressAt: now,
            visible: state.visible,
          }
        : state.visible
          ? {
              kind: "governing",
              acknowledgedNextSeq: state.nextSeq,
              lastProgressAt: now,
            }
          : {
              kind: "hidden",
              acknowledgedNextSeq: state.nextSeq,
              lastProgressAt: now,
            },
    );
    this.update(terminalId, flow);
  }

  bindDaemonSession(terminalId: string, daemonSessionId: string): void {
    const flow = this.flows.get(terminalId);

    if (!flow) {
      return;
    }

    this.streamFrom(terminalId, flow, daemonSessionId);
    this.update(terminalId, flow);
  }

  removeClient(terminalId: string, client: object): void {
    const flow = this.flows.get(terminalId);

    if (!flow?.clients.delete(client)) {
      return;
    }

    if (flow.clients.size > 0) {
      this.update(terminalId, flow);

      return;
    }

    if (flow.daemonSessionId !== null) {
      this.options.sendDaemonMessage(flow.daemonSessionId, {
        type: "terminal.stream",
        terminalId,
        enabled: false,
      });
    }

    this.forgetTerminal(terminalId);
  }

  acknowledge(terminalId: string, client: object, nextSeq: number): void {
    const flow = this.flows.get(terminalId);
    const flowClient = flow?.clients.get(client);

    if (!flow || !flowClient || nextSeq <= flowClient.acknowledgedNextSeq) {
      return;
    }

    const now = this.now();

    if (flowClient.kind === "stalled" && nextSeq >= flow.receivedNextSeq) {
      flow.clients.set(client, {
        kind: "governing",
        acknowledgedNextSeq: nextSeq,
        lastProgressAt: now,
      });
    } else {
      flowClient.acknowledgedNextSeq = nextSeq;
      flowClient.lastProgressAt = now;
    }

    this.update(terminalId, flow);
  }

  setVisible(terminalId: string, client: object, visible: boolean): void {
    const flow = this.flows.get(terminalId);
    const flowClient = flow?.clients.get(client);

    if (!flow || !flowClient) {
      return;
    }

    const now = this.now();

    switch (flowClient.kind) {
      case "non-acking":
        if (flowClient.visible === visible) {
          return;
        }

        flowClient.visible = visible;
        flowClient.lastProgressAt = now;
        break;
      case "hidden":
        if (!visible) {
          return;
        }

        flow.clients.set(client, {
          kind: "governing",
          acknowledgedNextSeq: flowClient.acknowledgedNextSeq,
          lastProgressAt: now,
        });
        break;
      case "governing":
      case "stalled":
        if (visible) {
          return;
        }

        flow.clients.set(client, {
          kind: "hidden",
          acknowledgedNextSeq: flowClient.acknowledgedNextSeq,
          lastProgressAt: now,
        });
        break;
    }

    this.update(terminalId, flow);
  }

  recordOutput(terminalId: string, daemonSessionId: string, seq: number): void {
    const flow = this.flows.get(terminalId);

    if (!flow || flow.daemonSessionId !== daemonSessionId) {
      return;
    }

    const previousNextSeq = flow.receivedNextSeq;
    flow.receivedNextSeq = Math.max(previousNextSeq, seq + 1);
    const now = this.now();

    for (const flowClient of flow.clients.values()) {
      if (flowClient.acknowledgedNextSeq >= previousNextSeq) {
        flowClient.lastProgressAt = now;
      }
    }

    this.update(terminalId, flow);
  }

  forgetTerminal(terminalId: string): void {
    const flow = this.flows.get(terminalId);

    if (!flow) {
      return;
    }

    this.clearStallTimeout(flow);
    this.flows.delete(terminalId);
  }

  private streamFrom(
    terminalId: string,
    flow: TerminalOutputFlow,
    daemonSessionId: string,
  ): void {
    if (flow.daemonSessionId === daemonSessionId) {
      return;
    }

    flow.daemonSessionId = daemonSessionId;
    flow.sentAckNextSeq = 0;
    this.options.sendDaemonMessage(daemonSessionId, {
      type: "terminal.stream",
      terminalId,
      enabled: true,
    });
  }

  private update(terminalId: string, flow: TerminalOutputFlow): void {
    const daemonSessionId = flow.daemonSessionId;

    if (daemonSessionId === null) {
      this.clearStallTimeout(flow);

      return;
    }

    let target: number | null = null;

    for (const flowClient of flow.clients.values()) {
      if (flowClient.kind === "governing") {
        target = Math.max(
          target ?? flowClient.acknowledgedNextSeq,
          flowClient.acknowledgedNextSeq,
        );
      }
    }

    if (target === null) {
      target = flow.receivedNextSeq;
    }

    if (target > flow.sentAckNextSeq) {
      flow.sentAckNextSeq = target;
      this.options.sendDaemonMessage(daemonSessionId, {
        type: "terminal.ack",
        terminalId,
        nextSeq: target,
      });
    }

    this.scheduleStallCheck(terminalId, flow);
  }

  private scheduleStallCheck(
    terminalId: string,
    flow: TerminalOutputFlow,
  ): void {
    let earliestStallAt: number | null = null;

    for (const flowClient of flow.clients.values()) {
      if (
        flowClient.kind === "governing" &&
        flowClient.acknowledgedNextSeq < flow.receivedNextSeq
      ) {
        const stallAt = flowClient.lastProgressAt + this.stallMs;
        earliestStallAt = Math.min(earliestStallAt ?? stallAt, stallAt);
      }
    }

    if (earliestStallAt === null) {
      this.clearStallTimeout(flow);

      return;
    }

    if (
      flow.stallTimer.kind === "armed" &&
      flow.stallTimer.fireAt === earliestStallAt
    ) {
      return;
    }

    this.clearStallTimeout(flow);

    const timeout = setTimeout(
      () => {
        flow.stallTimer = { kind: "idle" };
        this.markStalledClients(terminalId, flow);
      },
      Math.max(0, earliestStallAt - this.now()),
    );

    flow.stallTimer = {
      kind: "armed",
      fireAt: earliestStallAt,
      timeout,
    };
  }

  private markStalledClients(
    terminalId: string,
    flow: TerminalOutputFlow,
  ): void {
    const now = this.now();

    for (const [client, flowClient] of flow.clients.entries()) {
      if (
        flowClient.kind === "governing" &&
        flowClient.acknowledgedNextSeq < flow.receivedNextSeq &&
        now - flowClient.lastProgressAt >= this.stallMs
      ) {
        flow.clients.set(client, {
          kind: "stalled",
          acknowledgedNextSeq: flowClient.acknowledgedNextSeq,
          lastProgressAt: flowClient.lastProgressAt,
        });
      }
    }

    this.update(terminalId, flow);
  }

  private clearStallTimeout(flow: TerminalOutputFlow): void {
    if (flow.stallTimer.kind === "idle") {
      return;
    }

    clearTimeout(flow.stallTimer.timeout);
    flow.stallTimer = { kind: "idle" };
  }
}
