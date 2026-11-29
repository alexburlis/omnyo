export interface FakeIpcFrame {
  url: string;
}

export interface FakeIpcSender {
  id: number;
  mainFrame: FakeIpcFrame;
  isDestroyed(): boolean;
}

export interface FakeIpcEvent {
  sender: FakeIpcSender;
  senderFrame: FakeIpcFrame | null;
}

export type FakeIpcListener = (event: FakeIpcEvent, ...args: unknown[]) => void;

export type FakeIpcHandler = (
  event: FakeIpcEvent,
  ...args: unknown[]
) => unknown;

export interface FakeIpcMain {
  listeners: Map<string, FakeIpcListener>;
  handlers: Map<string, FakeIpcHandler>;
  on(channel: string, listener: FakeIpcListener): void;
  handle(channel: string, handler: FakeIpcHandler): void;
  emit(channel: string, event: FakeIpcEvent, ...args: unknown[]): void;
  invoke(
    channel: string,
    event: FakeIpcEvent,
    ...args: unknown[]
  ): Promise<unknown>;
  clear(): void;
}

export function createFakeIpcMain(): FakeIpcMain {
  const listeners = new Map<string, FakeIpcListener>();
  const handlers = new Map<string, FakeIpcHandler>();

  return {
    listeners,
    handlers,
    on(channel, listener) {
      listeners.set(channel, listener);
    },
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
    emit(channel, event, ...args) {
      const listener = listeners.get(channel);

      if (listener === undefined) {
        throw new Error(`Missing IPC listener for ${channel}`);
      }

      listener(event, ...args);
    },
    async invoke(channel, event, ...args) {
      const handler = handlers.get(channel);

      if (handler === undefined) {
        throw new Error(`Missing IPC handler for ${channel}`);
      }

      return handler(event, ...args);
    },
    clear() {
      listeners.clear();
      handlers.clear();
    },
  };
}

export function asFakeIpcMain(value: unknown): FakeIpcMain {
  return value as FakeIpcMain;
}

export function createFakeIpcEvent(
  id: number,
  options?: {
    url?: string;
    subframe?: boolean;
    destroyed?: boolean;
    senderFrame?: FakeIpcFrame | null;
  },
): FakeIpcEvent {
  const mainFrame: FakeIpcFrame = {
    url: options?.url ?? "https://app.omnyo.test/",
  };

  const sender: FakeIpcSender = {
    id,
    mainFrame,
    isDestroyed: () => options?.destroyed ?? false,
  };

  return {
    sender,
    senderFrame:
      options?.senderFrame !== undefined
        ? options.senderFrame
        : options?.subframe
          ? { url: mainFrame.url }
          : mainFrame,
  };
}
