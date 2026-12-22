import {
  bridgeConfirmPayloadSchema,
  bridgeConfirmResultSchema,
  bridgeConnectSignInResultSchema,
  bridgePromptPayloadSchema,
  bridgePromptResultSchema,
  type BridgeConfirmPayload,
  type BridgePromptPayload,
  compareBridgeVersions,
  isBridgeUsable,
  NATIVE_BRIDGE_GLOBAL,
  nativeFontScaleSchema,
  parseNativeShellHandshake,
  parseShellToPageEvent,
  safeAreaInsetsSchema,
  type NativeScreen,
  type NativeCapability,
  type NativeShellHandshake,
  type PageCapability,
  type PageToShellMessage,
  type SafeAreaInsets,
  type ShellToPageEvent,
} from "@omnyo/client-core/mobile-bridge";

interface NativeBridgeGlobal {
  post(message: unknown): void;
  request(kind: string, payload: unknown): Promise<unknown>;
  copyTextAndImage?(text: string, imageUrl: string): Promise<unknown>;
  copyRichText?(text: string, html: string): Promise<unknown>;
  subscribe(listener: (event: unknown) => void): () => void;
  safeArea?: unknown;
  fontScale?: unknown;
  keyboard?: unknown;
}

export interface NativeShell {
  handshake: NativeShellHandshake;
  safeArea(): SafeAreaInsets;
  fontScale(): number;
  has(capability: NativeCapability): boolean;
  post(message: unknown): void;
  request(kind: string, payload: unknown): Promise<unknown>;
  copyTextAndImage?(text: string, imageUrl: string): Promise<unknown>;
  copyRichText?(text: string, html: string): Promise<unknown>;
  subscribe(listener: (event: ShellToPageEvent) => void): () => void;
}

function readBridgeGlobal(): NativeBridgeGlobal | null {
  if (typeof window === "undefined") return null;

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions
  const root = (window as unknown as Record<string, unknown>)[
    NATIVE_BRIDGE_GLOBAL
  ];

  if (typeof root !== "object" || root === null) return null;
  const native = (root as Record<string, unknown>).native;

  if (typeof native !== "object" || native === null) return null;
  const candidate = native as Partial<NativeBridgeGlobal>;

  if (
    typeof candidate.post !== "function" ||
    typeof candidate.request !== "function" ||
    typeof candidate.subscribe !== "function"
  ) {
    return null;
  }

  return native as NativeBridgeGlobal;
}

const KNOWN_CAPABILITIES: Record<NativeCapability, true> = {
  haptic: true,
  badge: true,
  share: true,
  "open-external": true,
  "safe-area": true,
  "open-native": true,
  "keep-awake": true,
  "refresh-auth": true,
  "open-settings": true,
  "share-file": true,
  "font-scale": true,
  "confirm-prompt": true,
  "connect-sign-in": true,
  "bot-access": true,
  appearance: true,
  keyboard: true,
};

function isKnownCapability(value: unknown): value is NativeCapability {
  return typeof value === "string" && Object.hasOwn(KNOWN_CAPABILITIES, value);
}

function pickKnownCapabilities(value: unknown): unknown {
  return Array.isArray(value) ? value.filter(isKnownCapability) : value;
}

function pickHandshakeFields(bridge: NativeBridgeGlobal): unknown {
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions
  const source = bridge as unknown as Record<string, unknown>;

  return {
    bridgeVersion: source.bridgeVersion,
    appVersion: source.appVersion,
    appBuild: source.appBuild,
    androidVersionCode: source.androidVersionCode,
    platform: source.platform,
    profileMode: source.profileMode,
    secureContext: source.secureContext,
    safeArea: source.safeArea,
    fontScale: source.fontScale,
    capabilities: pickKnownCapabilities(source.capabilities),
  };
}

function buildNativeShell(): NativeShell | null {
  const bridge = readBridgeGlobal();

  if (bridge === null) return null;
  const handshake = parseNativeShellHandshake(pickHandshakeFields(bridge));

  if (handshake === null) return null;

  if (!isBridgeUsable(compareBridgeVersions(handshake.bridgeVersion))) {
    return null;
  }

  const capabilities = new Set<NativeCapability>(handshake.capabilities);

  return {
    handshake,
    safeArea: () => {
      const live = safeAreaInsetsSchema.safeParse(bridge.safeArea);

      return live.success ? live.data : handshake.safeArea;
    },
    fontScale: () => {
      const live = nativeFontScaleSchema.safeParse(bridge.fontScale);

      return live.success ? live.data : (handshake.fontScale ?? 1);
    },
    has: (capability) => capabilities.has(capability),
    post: (message) => bridge.post(message),
    request: (kind, payload) => bridge.request(kind, payload),
    copyRichText:
      typeof bridge.copyRichText === "function"
        ? bridge.copyRichText.bind(bridge)
        : undefined,
    copyTextAndImage:
      typeof bridge.copyTextAndImage === "function"
        ? bridge.copyTextAndImage.bind(bridge)
        : undefined,
    subscribe: (listener) =>
      bridge.subscribe((event) => {
        const parsed = parseShellToPageEvent(event);

        if (parsed !== null) listener(parsed);
      }),
  };
}

let cached: NativeShell | null = null;

export function getNativeShell(): NativeShell | null {
  cached ??= buildNativeShell();

  return cached;
}

export function resetNativeShellForTests(): void {
  cached = null;
}

export function isInsideNativeShell(): boolean {
  return getNativeShell() !== null;
}

export function isNativeIosShell(): boolean {
  return getNativeShell()?.handshake.platform === "ios";
}

export function shellSetKeepAwake(active: boolean): boolean {
  const shell = getNativeShell();

  if (shell === null || !shell.has("keep-awake")) return false;
  shell.post({ type: "keep-awake", active });

  return true;
}

export function shellOpenSettings(): boolean {
  const shell = getNativeShell();

  if (shell === null || !shell.has("open-settings")) return false;
  shell.post({ type: "open-settings" });

  return true;
}

export async function shellRefreshAuth(): Promise<boolean> {
  const shell = getNativeShell();

  if (shell === null || !shell.has("refresh-auth")) return false;

  try {
    await shell.request("refresh-auth", {});

    return true;
  } catch {
    return false;
  }
}

export async function shellShareFile(payload: {
  name: string;
  mimeType: string;
  base64: string;
}): Promise<boolean> {
  const shell = getNativeShell();

  if (shell === null || !shell.has("share-file")) return false;

  try {
    await shell.request("share-file", payload);

    return true;
  } catch {
    return false;
  }
}

export function shellHaptic(
  kind: Extract<PageToShellMessage, { type: "haptic" }>["kind"],
): void {
  const shell = getNativeShell();

  if (shell?.handshake.platform === "ios" && shell.has("haptic")) {
    shell.post({ type: "haptic", kind });
  }
}

export function shellOpenExternal(url: string): boolean {
  const shell = getNativeShell();

  if (shell === null || !shell.has("open-external")) return false;
  shell.post({ type: "open-external", url });

  return true;
}

export function shellOpenNative(screen: NativeScreen): boolean {
  const shell = getNativeShell();

  if (shell === null || !shell.has("open-native")) return false;
  shell.post({ type: "open-native", screen });

  return true;
}

export function canRequestConnectSignIn(): boolean {
  const shell = getNativeShell();

  return shell !== null && shell.has("connect-sign-in");
}

export async function shellRequestConnectSignIn(): Promise<{
  signedIn: boolean;
}> {
  const shell = getNativeShell();

  if (shell === null || !shell.has("connect-sign-in")) {
    throw new Error("Omnyo Connect account sign-in is unavailable");
  }

  return bridgeConnectSignInResultSchema.parse(
    await shell.request("connect-sign-in", {}),
  );
}

export function canOpenNativeScreen(): boolean {
  const shell = getNativeShell();

  return shell !== null && shell.has("open-native");
}

export interface NativeShellServerSummary {
  host: string;
  mode: NativeShellHandshake["profileMode"];
}

export function nativeShellServerSummary(): NativeShellServerSummary | null {
  const shell = getNativeShell();

  if (shell === null) return null;

  return { host: window.location.host, mode: shell.handshake.profileMode };
}

export function shellReportReady(path: string): void {
  getNativeShell()?.post({ type: "ready", path });
}

export function shellReportCapabilities(
  capabilities: readonly PageCapability[],
): void {
  getNativeShell()?.post({ type: "capabilities", capabilities });
}

export function shellReportPath(title: string, path: string): void {
  getNativeShell()?.post({ type: "title", title, path });
}

export async function shellConfirm(payload: BridgeConfirmPayload) {
  const shell = getNativeShell();

  if (shell?.handshake.platform !== "ios" || !shell.has("confirm-prompt"))
    throw new Error("Native confirmations are unavailable");
  const request = bridgeConfirmPayloadSchema.parse(payload);

  const result = bridgeConfirmResultSchema.parse(
    await shell.request("confirm", request),
  );

  if (
    result.actionId !== "cancel" &&
    !request.actions.some((action) => action.id === result.actionId)
  )
    throw new Error("Native confirmation returned an unknown action");

  return result;
}

export async function shellPrompt(payload: BridgePromptPayload) {
  const shell = getNativeShell();

  if (shell?.handshake.platform !== "ios" || !shell.has("confirm-prompt"))
    throw new Error("Native prompts are unavailable");

  return bridgePromptResultSchema.parse(
    await shell.request("prompt", bridgePromptPayloadSchema.parse(payload)),
  );
}
