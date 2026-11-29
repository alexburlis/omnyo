export interface DesktopIpcFrameLike {
  url: string;
}

export interface DesktopIpcSenderLike {
  id: number;
  mainFrame: DesktopIpcFrameLike | null;
  isDestroyed(): boolean;
}

export interface DesktopIpcEventLike {
  sender: DesktopIpcSenderLike;
  senderFrame: DesktopIpcFrameLike | null;
}

export interface TrustedApplicationIpcSenderOptions {
  applicationWindowWebContentsIds: ReadonlySet<number>;
  getAllowedAppOrigin(webContentsId: number): string | null;
  allowLocalViewUrl?: (url: string) => boolean;
  frameErrorMessage?: string;
  originErrorMessage?: string;
}

export interface TrustedApplicationIpcSender {
  frame: DesktopIpcFrameLike;
  frameUrl: string;
  origin: string | null;
}

export interface TrustedDedicatedWindowIpcSenderOptions {
  getWindowWebContentsId(): number | null;
  getAllowedUrl(): string | null;
  errorMessage?: string;
}

export function parseHttpOrigin(url: string | null | undefined): string | null {
  if (typeof url !== "string" || url.length === 0) return null;

  try {
    const parsed = new URL(url);

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    return parsed.origin;
  } catch {
    return null;
  }
}

export function assertTrustedApplicationIpcSender(
  event: DesktopIpcEventLike,
  options: TrustedApplicationIpcSenderOptions,
): TrustedApplicationIpcSender {
  const frame = event.senderFrame;

  if (
    !options.applicationWindowWebContentsIds.has(event.sender.id) ||
    event.sender.isDestroyed() ||
    frame === null ||
    frame !== event.sender.mainFrame
  ) {
    throw new Error(
      options.frameErrorMessage ??
        "IPC action is limited to the current Omnyo app frame",
    );
  }

  if (options.allowLocalViewUrl?.(frame.url) === true) {
    return {
      frame,
      frameUrl: frame.url,
      origin: null,
    };
  }

  const allowedOrigin = parseHttpOrigin(
    options.getAllowedAppOrigin(event.sender.id),
  );

  const frameOrigin = parseHttpOrigin(frame.url);

  if (
    allowedOrigin === null ||
    frameOrigin === null ||
    frameOrigin !== allowedOrigin
  ) {
    throw new Error(
      options.originErrorMessage ??
        "IPC action is limited to the selected Omnyo app origin",
    );
  }

  return {
    frame,
    frameUrl: frame.url,
    origin: frameOrigin,
  };
}

export function isTrustedApplicationIpcSender(
  event: DesktopIpcEventLike,
  options: TrustedApplicationIpcSenderOptions,
): boolean {
  try {
    assertTrustedApplicationIpcSender(event, options);

    return true;
  } catch {
    return false;
  }
}

export function assertTrustedDedicatedWindowIpcSender(
  event: DesktopIpcEventLike,
  options: TrustedDedicatedWindowIpcSenderOptions,
): { frame: DesktopIpcFrameLike; frameUrl: string } {
  const expectedId = options.getWindowWebContentsId();
  const allowedUrl = options.getAllowedUrl();
  const frame = event.senderFrame;

  if (
    expectedId === null ||
    allowedUrl === null ||
    event.sender.id !== expectedId ||
    event.sender.isDestroyed() ||
    frame === null ||
    frame !== event.sender.mainFrame ||
    frame.url !== allowedUrl
  ) {
    throw new Error(
      options.errorMessage ??
        "IPC action is limited to its dedicated Omnyo window",
    );
  }

  return {
    frame,
    frameUrl: frame.url,
  };
}

export interface TrustedIpcRegistrar<
  THandleEvent extends DesktopIpcEventLike = DesktopIpcEventLike,
  TOnEvent extends DesktopIpcEventLike = DesktopIpcEventLike,
> {
  handle<TArgs extends readonly unknown[], TResult>(
    channel: string,
    handler: (
      event: THandleEvent,
      ...args: TArgs
    ) => TResult | Promise<TResult>,
    options?: TrustedApplicationIpcSenderOptions,
  ): void;
  on<TArgs extends readonly unknown[]>(
    channel: string,
    listener: (event: TOnEvent, ...args: TArgs) => void,
    options?: TrustedApplicationIpcSenderOptions,
  ): void;
}

export function createTrustedIpcRegistrar<
  THandleEvent extends DesktopIpcEventLike,
  TOnEvent extends DesktopIpcEventLike,
>(
  ipc: {
    handle<TArgs extends readonly unknown[]>(
      channel: string,
      handler: (event: THandleEvent, ...args: TArgs) => unknown,
    ): void;
    on<TArgs extends readonly unknown[]>(
      channel: string,
      listener: (event: TOnEvent, ...args: TArgs) => void,
    ): void;
  },
  defaultOptions: TrustedApplicationIpcSenderOptions,
): TrustedIpcRegistrar<THandleEvent, TOnEvent> {
  return {
    handle<TArgs extends readonly unknown[], TResult>(
      channel: string,
      handler: (
        event: THandleEvent,
        ...args: TArgs
      ) => TResult | Promise<TResult>,
      options = defaultOptions,
    ) {
      ipc.handle<TArgs>(channel, (event, ...args) => {
        assertTrustedApplicationIpcSender(event, options);

        return handler(event, ...args);
      });
    },
    on<TArgs extends readonly unknown[]>(
      channel: string,
      listener: (event: TOnEvent, ...args: TArgs) => void,
      options = defaultOptions,
    ) {
      ipc.on<TArgs>(channel, (event, ...args) => {
        if (!isTrustedApplicationIpcSender(event, options)) {
          return;
        }

        listener(event, ...args);
      });
    },
  };
}
