import { vi } from "vitest";

interface MockSourceRecord {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  triggerEnded: () => void;
}

interface MockGainRecord {
  value: number;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockAudioContextOptions {
  initialState?: AudioContextState | "interrupted";
  resumeImpl?: (ctx: MockAudioContext) => Promise<void>;
  autoEnd?: boolean;
}

export class MockAudioContext {
  gainWrites: number[] = [];
  static instances: MockAudioContext[] = [];
  state: AudioContextState | "interrupted";
  destination = {};
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  decodedLengths: number[] = [];
  sources: MockSourceRecord[] = [];
  gains: MockGainRecord[] = [];
  private listeners = new Map<string, Set<() => void>>();
  private readonly resumeImpl?: (ctx: MockAudioContext) => Promise<void>;
  private readonly autoEnd: boolean;

  constructor(options: MockAudioContextOptions = {}) {
    this.state = options.initialState ?? "suspended";
    this.resumeImpl = options.resumeImpl;
    this.autoEnd = options.autoEnd ?? true;
    MockAudioContext.instances.push(this);
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  emitStateChange(nextState: AudioContextState | "interrupted"): void {
    this.state = nextState;
    for (const listener of this.listeners.get("statechange") ?? []) listener();
  }

  async resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.resumeImpl) {
      await this.resumeImpl(this);
      return;
    }
    this.emitStateChange("running");
  }

  async suspend(): Promise<void> {
    this.suspendCalls += 1;
    this.emitStateChange("suspended");
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.emitStateChange("closed");
  }

  async decodeAudioData(buffer: ArrayBuffer): Promise<AudioBuffer> {
    const length = buffer.byteLength;
    this.decodedLengths.push(length);
    structuredClone(buffer, { transfer: [buffer] });
    return { length } as unknown as AudioBuffer;
  }

  createGain(): GainNode {
    const { gainWrites } = this;
    const record: MockGainRecord = {
      value: 1,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    this.gains.push(record);
    return {
      gain: {
        get value() {
          return record.value;
        },
        set value(next: number) {
          gainWrites.push(next);
          record.value = next;
        },
      },
      connect: record.connect,
      disconnect: record.disconnect,
    } as unknown as GainNode;
  }

  createBufferSource(): AudioBufferSourceNode {
    const record: MockSourceRecord = {
      buffer: null,
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      triggerEnded() {
        record.onended?.();
      },
    };
    record.start.mockImplementation(() => {
      if (this.autoEnd) record.triggerEnded();
    });
    this.sources.push(record);
    return {
      get buffer() {
        return record.buffer;
      },
      set buffer(next: AudioBuffer | null) {
        record.buffer = next;
      },
      get onended() {
        return record.onended;
      },
      set onended(next: (() => void) | null) {
        record.onended = next;
      },
      connect: record.connect,
      disconnect: record.disconnect,
      start: record.start,
    } as unknown as AudioBufferSourceNode;
  }
}

export function createMockAudioContextClass(options: MockAudioContextOptions = {}) {
  MockAudioContext.instances = [];
  return class extends MockAudioContext {
    constructor() {
      super(options);
    }
  };
}
