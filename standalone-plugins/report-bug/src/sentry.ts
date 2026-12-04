import {
  DEFAULT_OMNYO_BUG_REPORT_SENTRY_DSN,
  type BugContextSnapshot,
  type ScreenshotAttachment,
} from "./contract.ts";
import { sanitizeFilename, scrubContextSnapshot, scrubText } from "./scrub.ts";

export interface ParsedSentryDsn {
  dsn: string;
  endpoint: string;
  publicKey: string;
  projectId: string;
}

export type ResolvedSentryTarget =
  | {
      configured: true;
      source: "plugin-setting" | "server-config" | "default";
      target: ParsedSentryDsn;
    }
  | {
      configured: false;
      source: "disabled";
      reason: "disabled-by-setting" | "invalid-dsn";
    };

export interface ServerEnrichedThreadMetadata {
  providerId: string;
  status: string;
  originKind: string | null;
  originPluginId: string | null;
  visibility: string;
  archived: boolean;
  hasEnvironment: boolean;
  environmentProvisionType: string | null;
  queuedMessageCount: number;
  activeBackgroundAgentCount: number;
}

export interface ServerEnrichedPluginSummary {
  id: string;
  version: string;
  status: string;
  enabled: boolean;
}

export interface ServerBugReportContext {
  client: BugContextSnapshot;
  server: {
    appVersion: string;
    platform: string;
    arch: string;
    nodeVersion: string;
    primaryHostPlatform: string | null;
  };
  thread: ServerEnrichedThreadMetadata | null;
  plugins: readonly ServerEnrichedPluginSummary[];
}

export interface DecodedEnvelopeAttachment {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface BuildSentryFeedbackEnvelopeArgs {
  eventId: string;
  dsn: string;
  release: string;
  environment: string;
  message: string;
  email?: string;
  associatedEventId?: string;
  context: ServerBugReportContext;
  attachments: readonly ScreenshotAttachment[];
  homeDir?: string;
  sentAtIso?: string;
}

interface SentryFeedbackContextPayload {
  message: string;
  source: string;
  url: string;
  contact_email?: string;
  associated_event_id?: string;
}

export type SentrySendResult =
  | { ok: true; statusCode: number }
  | {
      ok: false;
      reason: "timeout" | "rejected" | "network";
      statusCode?: number;
      detail: string;
    };

const SENTRY_SDK_NAME = "omnyo.plugin.report-bug";

const SENTRY_SDK_VERSION = "0.1.0";

const SENTRY_FEEDBACK_SOURCE = "omnyo-report-bug-plugin";

const DISABLED_VALUES: ReadonlySet<string> = new Set(["off", "disabled", "false", "none"]);

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

export function isSentrySettingDisabled(value: string | undefined): boolean {
  if (value === undefined) return false;

  return DISABLED_VALUES.has(value.trim().toLowerCase());
}

export function parseSentryDsn(raw: string): ParsedSentryDsn | null {
  const trimmed = raw.trim();

  if (trimmed === "") return null;

  let parsed: URL;

  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const isHttps = parsed.protocol === "https:";

  const isLocalHttp = parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);

  if (!isHttps && !isLocalHttp) return null;

  const publicKey = parsed.username.trim();
  const pathSegments = parsed.pathname.split("/").filter((seg) => seg !== "");
  const projectId = pathSegments.at(-1) ?? "";

  if (
    publicKey === "" ||
    projectId === "" ||
    !/^[A-Za-z0-9_-]+$/u.test(publicKey) ||
    !/^\d+$/u.test(projectId)
  ) {
    return null;
  }

  const basePathSegments = pathSegments.slice(0, -1);

  const basePath = basePathSegments.length > 0 ? `/${basePathSegments.join("/")}` : "";

  const origin = `${parsed.protocol}//${parsed.host}`;

  return {
    dsn: trimmed,
    endpoint: `${origin}${basePath}/api/${projectId}/envelope/`,
    publicKey,
    projectId,
  };
}

export function resolveSentryTarget(
  pluginSettingDsn: string | undefined,
  serverConfigDsn: string | undefined,
): ResolvedSentryTarget {
  const trimmedSetting = pluginSettingDsn?.trim();

  if (trimmedSetting !== undefined && trimmedSetting !== "") {
    if (isSentrySettingDisabled(trimmedSetting)) {
      return {
        configured: false,
        source: "disabled",
        reason: "disabled-by-setting",
      };
    }

    const parsedSetting = parseSentryDsn(trimmedSetting);

    if (parsedSetting === null) {
      return {
        configured: false,
        source: "disabled",
        reason: "invalid-dsn",
      };
    }

    return {
      configured: true,
      source: "plugin-setting",
      target: parsedSetting,
    };
  }

  const trimmedServer = serverConfigDsn?.trim();

  if (trimmedServer !== undefined && trimmedServer !== "") {
    const parsedServer = parseSentryDsn(trimmedServer);

    if (parsedServer !== null) {
      return {
        configured: true,
        source: "server-config",
        target: parsedServer,
      };
    }
  }

  const fallback = parseSentryDsn(DEFAULT_OMNYO_BUG_REPORT_SENTRY_DSN);

  if (fallback === null) {
    return {
      configured: false,
      source: "disabled",
      reason: "invalid-dsn",
    };
  }

  return {
    configured: true,
    source: "default",
    target: fallback,
  };
}

export function decodeBase64Bytes(base64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(base64, "base64"));
}

function concatEnvelopeChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;

  for (const chunk of chunks) total += chunk.length;

  const merged = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  return merged;
}

export function buildSentryFeedbackEnvelope(args: BuildSentryFeedbackEnvelopeArgs): Uint8Array {
  const encoder = new TextEncoder();
  const sentAt = args.sentAtIso ?? new Date().toISOString();

  const scrubbedContext: ServerBugReportContext = {
    client: scrubContextSnapshot(args.context.client, args.homeDir),
    server: { ...args.context.server },
    thread: args.context.thread === null ? null : { ...args.context.thread },
    plugins: args.context.plugins.slice(0, 100),
  };

  const scrubbedMessage = scrubText(args.message, args.homeDir, 4_000);

  const autoAttachmentCount = args.attachments.filter(
    (item) => item.kind === "viewport-redacted",
  ).length;

  const userAttachmentCount = args.attachments.length - autoAttachmentCount;

  const envelopeHeader = JSON.stringify({
    event_id: args.eventId,
    sent_at: sentAt,
    dsn: args.dsn,
    sdk: {
      name: SENTRY_SDK_NAME,
      version: SENTRY_SDK_VERSION,
    },
  });

  const feedbackContext: SentryFeedbackContextPayload = {
    message: scrubbedMessage,
    source: SENTRY_FEEDBACK_SOURCE,
    url: `app://${scrubbedContext.client.routePattern}`,
  };

  if (args.email !== undefined) {
    feedbackContext.contact_email = args.email;
  }

  if (args.associatedEventId !== undefined) {
    feedbackContext.associated_event_id = args.associatedEventId;
  }

  const feedbackEvent = {
    event_id: args.eventId,
    timestamp: Math.floor(Date.parse(sentAt) / 1000),
    type: "feedback",
    level: "info",
    platform: "javascript",
    release: args.release,
    environment: args.environment,
    sdk: {
      name: SENTRY_SDK_NAME,
      version: SENTRY_SDK_VERSION,
    },
    tags: {
      source: SENTRY_FEEDBACK_SOURCE,
      view: scrubbedContext.client.view,
      surface: scrubbedContext.client.surface,
      platform: scrubbedContext.server.platform,
      arch: scrubbedContext.server.arch,
      color_scheme: scrubbedContext.client.appearance.colorScheme,
      route_pattern: scrubbedContext.client.routePattern,
      has_auto_screenshot: String(autoAttachmentCount > 0),
      user_screenshot_count: String(userAttachmentCount),
    },
    contexts: {
      feedback: feedbackContext,
      omnyo_context: scrubbedContext,
    },
  };

  const contextJsonBytes = encoder.encode(JSON.stringify(scrubbedContext, null, 2));

  const chunks: Uint8Array[] = [
    encoder.encode(
      `${envelopeHeader}\n${JSON.stringify({ type: "feedback" })}\n${JSON.stringify(feedbackEvent)}\n`,
    ),
    encoder.encode(
      `${JSON.stringify({
        type: "attachment",
        length: contextJsonBytes.length,
        filename: "omnyo-context.json",
        content_type: "application/json",
        attachment_type: "event.attachment",
      })}\n`,
    ),
    contextJsonBytes,
  ];

  for (let index = 0; index < args.attachments.length; index += 1) {
    const attachment = args.attachments[index];

    if (attachment === undefined) continue;

    const bytes = decodeBase64Bytes(attachment.base64);

    const filename = sanitizeFilename(attachment.filename, `screenshot-${index + 1}.png`);

    chunks.push(
      encoder.encode(
        `\n${JSON.stringify({
          type: "attachment",
          length: bytes.length,
          filename,
          content_type: attachment.mimeType,
          attachment_type: "event.attachment",
        })}\n`,
      ),
    );
    chunks.push(bytes);
  }

  return concatEnvelopeChunks(chunks);
}

export function buildSentryAuthHeader(publicKey: string): string {
  return `Sentry sentry_version=7, sentry_key=${publicKey}, sentry_client=${SENTRY_SDK_NAME}/${SENTRY_SDK_VERSION}`;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export async function sendSentryFeedbackEnvelope(
  target: ParsedSentryDsn,
  envelope: Uint8Array,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 12_000,
): Promise<SentrySendResult> {
  try {
    const response = await fetchImpl(target.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": buildSentryAuthHeader(target.publicKey),
      },
      body: new Uint8Array(envelope),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, statusCode: response.status };
    }

    const detailText = await response.text().catch(() => "");

    return {
      ok: false,
      reason: "rejected",
      statusCode: response.status,
      detail:
        detailText.trim() !== ""
          ? `HTTP ${response.status}: ${detailText.trim().slice(0, 160)}`
          : `HTTP ${response.status}`,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      return {
        ok: false,
        reason: "timeout",
        detail: "Sentry did not answer before the timeout.",
      };
    }

    return {
      ok: false,
      reason: "network",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
