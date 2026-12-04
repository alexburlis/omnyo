import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_OMNYO_BUG_REPORT_SENTRY_DSN, type ScreenshotAttachment } from "../src/contract.ts";
import { sanitizeFilename, scrubText } from "../src/scrub.ts";
import {
  buildSentryAuthHeader,
  buildSentryFeedbackEnvelope,
  parseSentryDsn,
  resolveSentryTarget,
  sendSentryFeedbackEnvelope,
  type ServerBugReportContext,
} from "../src/sentry.ts";

const cleanupServers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanupServers.splice(0).map((stop) => stop()));
});

function sampleServerContext(): ServerBugReportContext {
  return {
    client: {
      capturedAt: "2026-12-04T15:00:00.000Z",
      routePath: "/threads/thr_123456",
      routePattern: "/threads/:threadId",
      queryKeys: ["tab"],
      view: "thread",
      projectId: "proj_1",
      threadId: "thr_123456",
      panel: { kind: "terminal", hasResource: true },
      surface: "desktop",
      viewport: { width: 1440, height: 900, dpr: 2, isCompact: false },
      appearance: { colorScheme: "dark", themeClass: "theme-obsidian" },
      layout: { splitPaneCount: 1, openDialogCount: 0, sidebarVisible: true },
      clientRelease: {
        webRelease: "web-abc",
        sourceRevision: "deadbeef",
        userAgentSummary: "Electron/44",
      },
      recentErrors: [],
    },
    server: {
      appVersion: "1.0.251",
      platform: "darwin",
      arch: "arm64",
      nodeVersion: "v24.22.1",
      primaryHostPlatform: "darwin",
    },
    thread: {
      providerId: "claude-code",
      status: "idle",
      originKind: "user",
      originPluginId: null,
      visibility: "visible",
      archived: false,
      hasEnvironment: true,
      environmentProvisionType: "worktree",
      queuedMessageCount: 0,
      activeBackgroundAgentCount: 0,
    },
    plugins: [
      {
        id: "omnyo--report-bug",
        version: "0.1.0",
        status: "running",
        enabled: true,
      },
    ],
  };
}

const envelopeHeaderSchema = z.object({
  event_id: z.string(),
});

const envelopeItemHeaderSchema = z.object({
  type: z.string(),
  length: z.number().optional(),
  filename: z.string().optional(),
  content_type: z.string().optional(),
  attachment_type: z.string().optional(),
});

const feedbackPayloadSchema = z.object({
  type: z.string(),
  contexts: z.object({
    feedback: z.object({
      message: z.string(),
      contact_email: z.string().optional(),
    }),
  }),
  tags: z.object({
    has_auto_screenshot: z.string(),
  }),
});

interface ParsedEnvelopeItem {
  header: z.infer<typeof envelopeItemHeaderSchema>;
  payload: Uint8Array;
}

interface ParsedBinaryEnvelope {
  header: z.infer<typeof envelopeHeaderSchema>;
  items: ParsedEnvelopeItem[];
}

function parseBinaryEnvelope(bytes: Uint8Array): ParsedBinaryEnvelope {
  let offset = 0;

  const readLine = (): string => {
    let end = offset;

    while (end < bytes.length && bytes[end] !== 10) {
      end += 1;
    }

    const line = new TextDecoder().decode(bytes.subarray(offset, end));
    offset = end + 1;

    return line;
  };

  const header = envelopeHeaderSchema.parse(JSON.parse(readLine()));
  const items: ParsedEnvelopeItem[] = [];

  while (offset < bytes.length) {
    const itemHeader = envelopeItemHeaderSchema.parse(JSON.parse(readLine()));
    const declaredLength = itemHeader.length;

    if (declaredLength !== undefined) {
      const payload = bytes.subarray(offset, offset + declaredLength);
      offset += declaredLength + 1;
      items.push({ header: itemHeader, payload });
    } else {
      const line = readLine();
      items.push({
        header: itemHeader,
        payload: new TextEncoder().encode(line),
      });
    }
  }

  return { header, items };
}

describe("DSN parsing and resolution", () => {
  it("parses standard Sentry HTTPS and loopback HTTP DSNs", () => {
    const parsed = parseSentryDsn(DEFAULT_OMNYO_BUG_REPORT_SENTRY_DSN);

    expect(parsed).toEqual({
      dsn: DEFAULT_OMNYO_BUG_REPORT_SENTRY_DSN,
      endpoint: "https://o4510702759706624.ingest.de.sentry.io/api/4512400759849040/envelope/",
      publicKey: "74e386708d0e3e948b81b18e2786f03f",
      projectId: "4512400759849040",
    });

    const local = parseSentryDsn("http://public123@127.0.0.1:9999/42");
    expect(local?.endpoint).toBe("http://127.0.0.1:9999/api/42/envelope/");
    expect(parseSentryDsn("http://public123@example.com/42")).toBeNull();
    expect(parseSentryDsn("not-a-url")).toBeNull();
  });

  it("resolves plugin setting, server config, default fallback, and off", () => {
    expect(resolveSentryTarget("off", "https://srv@sentry.test/1")).toEqual({
      configured: false,
      source: "disabled",
      reason: "disabled-by-setting",
    });

    expect(
      resolveSentryTarget("https://plug@sentry.test/10", "https://srv@sentry.test/20"),
    ).toMatchObject({
      configured: true,
      source: "plugin-setting",
      target: { projectId: "10" },
    });

    expect(resolveSentryTarget("", "https://srv@sentry.test/20")).toMatchObject({
      configured: true,
      source: "server-config",
      target: { projectId: "20" },
    });

    expect(resolveSentryTarget("", "")).toMatchObject({
      configured: true,
      source: "default",
      target: { projectId: "4512400759849040" },
    });
  });
});

describe("scrubbing and binary Sentry envelope framing", () => {
  it("redacts credentials and home paths without truncating message structure", () => {
    const raw =
      "Failed with Bearer secret-token-12345 and sk-proj-abcdefghijklm at /Users/alex/projects/omnyo and op://Private/Key/token";

    const scrubbed = scrubText(raw, "/Users/alex");

    expect(scrubbed).not.toContain("secret-token-12345");
    expect(scrubbed).not.toContain("sk-proj-abcdefghijklm");
    expect(scrubbed).not.toContain("/Users/alex");
    expect(scrubbed).not.toContain("op://Private");
    expect(scrubbed).toContain("~/projects/omnyo");
  });

  it("sanitizes filenames against path traversal", () => {
    expect(sanitizeFilename("../../etc/passwd.png")).toBe("passwd.png");
    expect(sanitizeFilename("...   ", "fallback.png")).toBe("fallback.png");
  });

  it("frames feedback, context JSON, and binary screenshot attachments accurately", () => {
    const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2]);

    const attachment: ScreenshotAttachment = {
      kind: "viewport-redacted",
      filename: "omnyo-view-redacted.png",
      mimeType: "image/png",
      width: 1200,
      height: 800,
      base64: Buffer.from(pngBytes).toString("base64"),
      redacted: true,
      redactedRegionCount: 4,
      redactedTextCount: 19,
    };

    const envelope = buildSentryFeedbackEnvelope({
      eventId: "a1b2c3d4e5f678901234567890abcdef",
      dsn: DEFAULT_OMNYO_BUG_REPORT_SENTRY_DSN,
      release: "1.0.251",
      environment: "production",
      message: "Split pane clipped with Bearer supersecret12345 in /Users/alex",
      email: "user@example.com",
      context: sampleServerContext(),
      attachments: [attachment],
      homeDir: "/Users/alex",
      sentAtIso: "2026-12-04T15:00:00.000Z",
    });

    const parsed = parseBinaryEnvelope(envelope);
    expect(parsed.header.event_id).toBe("a1b2c3d4e5f678901234567890abcdef");
    expect(parsed.items).toHaveLength(3);

    expect(parsed.items[0]?.header.type).toBe("feedback");

    const feedback = feedbackPayloadSchema.parse(
      JSON.parse(new TextDecoder().decode(parsed.items[0]!.payload)),
    );

    expect(feedback.type).toBe("feedback");
    expect(feedback.contexts.feedback.contact_email).toBe("user@example.com");
    expect(feedback.contexts.feedback.message).not.toContain("supersecret12345");
    expect(feedback.contexts.feedback.message).not.toContain("/Users/alex");
    expect(feedback.tags.has_auto_screenshot).toBe("true");

    expect(parsed.items[1]?.header).toMatchObject({
      type: "attachment",
      filename: "omnyo-context.json",
      content_type: "application/json",
      attachment_type: "event.attachment",
    });

    expect(parsed.items[2]?.header).toMatchObject({
      type: "attachment",
      filename: "omnyo-view-redacted.png",
      content_type: "image/png",
      attachment_type: "event.attachment",
      length: pngBytes.length,
    });
    expect([...parsed.items[2]!.payload]).toEqual([...pngBytes]);
  });

  it("delivers envelope over HTTP with Sentry auth header and handles failures", async () => {
    let seenAuth = "";
    let seenContentType = "";
    let seenBytes = 0;
    let statusToSend = 200;

    const server = createServer((req, res) => {
      seenAuth = String(req.headers["x-sentry-auth"] ?? "");
      seenContentType = String(req.headers["content-type"] ?? "");
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seenBytes = Buffer.concat(chunks).length;
        res.statusCode = statusToSend;
        res.end(statusToSend === 200 ? '{"id":"ok"}' : "rate limited");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanupServers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const target = parseSentryDsn(`http://mykey123@127.0.0.1:${port}/77`)!;

    const envelope = buildSentryFeedbackEnvelope({
      eventId: "11111111222222223333333344444444",
      dsn: target.dsn,
      release: "1.0.251",
      environment: "production",
      message: "Test delivery",
      context: sampleServerContext(),
      attachments: [],
    });

    const ok = await sendSentryFeedbackEnvelope(target, envelope);
    expect(ok).toEqual({ ok: true, statusCode: 200 });
    expect(seenAuth).toBe(buildSentryAuthHeader("mykey123"));
    expect(seenContentType).toBe("application/x-sentry-envelope");
    expect(seenBytes).toBe(envelope.length);

    statusToSend = 429;
    const rejected = await sendSentryFeedbackEnvelope(target, envelope);
    expect(rejected).toMatchObject({
      ok: false,
      reason: "rejected",
      statusCode: 429,
    });
  });
});
