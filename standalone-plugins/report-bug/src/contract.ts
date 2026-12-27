import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const BUG_REPORT_MESSAGE_MAX_CHARS = 4_000;

export const BUG_REPORT_EMAIL_MAX_CHARS = 254;

export const MAX_SCREENSHOT_ATTACHMENTS = 5;

export const MAX_SINGLE_ATTACHMENT_BASE64_CHARS = 2_800_000;

export const MAX_TOTAL_ATTACHMENT_DECODED_BYTES = 6 * 1024 * 1024;

export const MAX_RECENT_CLIENT_ERRORS = 5;

export const MAX_RECENT_REPORT_RECEIPTS = 10;

export const DEFAULT_OMNYO_BUG_REPORT_SENTRY_DSN =
  "https://74e386708d0e3e948b81b18e2786f03f@o4510702759706624.ingest.de.sentry.io/4512400759849040";

export function estimateDecodedBase64Bytes(base64: string): number {
  const clean = base64.replace(/\s+/gu, "");

  let padding = 0;

  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;

  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export const bugReportEventIdSchema = z.string().regex(/^[a-f0-9]{32}$/u);

export const bugReportEmailSchema = z
  .string()
  .trim()
  .max(BUG_REPORT_EMAIL_MAX_CHARS)
  .pipe(z.email());

export const screenshotAttachmentSchema = z.object({
  kind: z.enum(["viewport-redacted", "user-upload"]),
  filename: z.string().trim().min(1).max(120),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  width: z.number().int().positive().max(8_192),
  height: z.number().int().positive().max(8_192),
  base64: z
    .string()
    .min(4)
    .max(MAX_SINGLE_ATTACHMENT_BASE64_CHARS)
    .regex(/^[A-Za-z0-9+/=]+$/u),
  redacted: z.boolean(),
  redactedRegionCount: z.number().int().min(0).max(10_000).optional(),
  redactedTextCount: z.number().int().min(0).max(50_000).optional(),
});

export type ScreenshotAttachment = z.infer<typeof screenshotAttachmentSchema>;

export const clientErrorEntrySchema = z.object({
  kind: z.enum(["error", "unhandledrejection"]),
  name: z.string().trim().min(1).max(80),
  message: z.string().trim().min(1).max(300),
  at: z.string().trim().min(1).max(40),
});

export type ClientErrorEntry = z.infer<typeof clientErrorEntrySchema>;

export const bugContextViewSchema = z.enum([
  "compose",
  "thread",
  "settings",
  "archive",
  "tools",
  "plugin",
  "other",
]);

export type BugContextView = z.infer<typeof bugContextViewSchema>;

export const bugContextSnapshotSchema = z.object({
  capturedAt: z.string().trim().min(1).max(40),
  routePath: z.string().trim().min(1).max(240),
  routePattern: z.string().trim().min(1).max(240),
  queryKeys: z.array(z.string().trim().min(1).max(60)).max(20),
  view: bugContextViewSchema,
  projectId: z.string().trim().min(1).max(120).nullable(),
  threadId: z.string().trim().min(1).max(120).nullable(),
  panel: z
    .object({
      kind: z.string().trim().min(1).max(40),
      hasResource: z.boolean(),
    })
    .nullable(),
  surface: z.enum(["desktop", "web"]),
  viewport: z.object({
    width: z.number().int().positive().max(16_384),
    height: z.number().int().positive().max(16_384),
    dpr: z.number().positive().max(8),
    isCompact: z.boolean(),
  }),
  appearance: z.object({
    colorScheme: z.enum(["dark", "light"]),
    themeClass: z.string().trim().min(1).max(80).nullable(),
  }),
  layout: z.object({
    splitPaneCount: z.number().int().min(0).max(20),
    openDialogCount: z.number().int().min(0).max(20),
    sidebarVisible: z.boolean(),
  }),
  clientRelease: z.object({
    webRelease: z.string().trim().min(1).max(80).nullable(),
    sourceRevision: z.string().trim().min(1).max(80).nullable(),
    userAgentSummary: z.string().trim().min(1).max(160),
  }),
  recentErrors: z.array(clientErrorEntrySchema).max(MAX_RECENT_CLIENT_ERRORS),
});

export type BugContextSnapshot = z.infer<typeof bugContextSnapshotSchema>;

export const submitBugReportInputSchema = z
  .object({
    eventId: bugReportEventIdSchema.optional(),
    message: z.string().trim().min(1).max(BUG_REPORT_MESSAGE_MAX_CHARS),
    email: bugReportEmailSchema.optional(),
    associatedEventId: bugReportEventIdSchema.optional(),
    context: bugContextSnapshotSchema,
    attachments: z.array(screenshotAttachmentSchema).max(MAX_SCREENSHOT_ATTACHMENTS),
  })
  .superRefine((value, ctx) => {
    let totalBytes = 0;

    for (const attachment of value.attachments) {
      totalBytes += estimateDecodedBase64Bytes(attachment.base64);
    }

    if (totalBytes > MAX_TOTAL_ATTACHMENT_DECODED_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: ["attachments"],
        message: "Attached screenshots exceed the 6 MB total limit.",
      });
    }
  });

export type SubmitBugReportInput = z.infer<typeof submitBugReportInputSchema>;

export const submitBugReportOutputSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("sent"),
    reportId: bugReportEventIdSchema,
    sentAt: z.string().min(1),
    attachmentCount: z.number().int().min(0),
  }),
  z.object({
    status: z.literal("disabled"),
    reason: z.enum(["disabled-by-setting", "invalid-dsn"]),
  }),
]);

export type SubmitBugReportOutput = z.infer<typeof submitBugReportOutputSchema>;

export const reportReceiptSchema = z.object({
  id: bugReportEventIdSchema,
  sentAt: z.string().min(1),
  view: bugContextViewSchema,
  routePattern: z.string().min(1).max(240),
  screenshotCount: z.number().int().min(0).max(MAX_SCREENSHOT_ATTACHMENTS),
  summary: z.string().min(1).max(120),
  status: z.literal("sent"),
});

export type ReportReceipt = z.infer<typeof reportReceiptSchema>;

export const statusOutputSchema = z.object({
  configured: z.boolean(),
  disabledBySetting: z.boolean(),
  source: z.enum(["plugin-setting", "server-config", "default", "disabled"]),
  defaultEmail: z.string().max(BUG_REPORT_EMAIL_MAX_CHARS),
  includeAutoScreenshotByDefault: z.boolean(),
  recentReports: z.array(reportReceiptSchema).max(MAX_RECENT_REPORT_RECEIPTS),
});

export type BugReportStatus = z.infer<typeof statusOutputSchema>;

export const rpcContract = defineRpcContract({
  status: {
    input: z.null(),
    output: statusOutputSchema,
  },
  submit: {
    input: submitBugReportInputSchema,
    output: submitBugReportOutputSchema,
  },
  saveEmail: {
    input: z.object({
      email: z.union([z.literal(""), bugReportEmailSchema]),
    }),
    output: z.object({
      email: z.string().max(BUG_REPORT_EMAIL_MAX_CHARS),
    }),
  },
  clearHistory: {
    input: z.null(),
    output: z.object({
      cleared: z.literal(true),
    }),
  },
});

const DISABLED_VALUES: ReadonlySet<string> = new Set(["off", "disabled", "false", "none"]);

export function isSentrySettingDisabled(value: string | number | boolean | undefined): boolean {
  if (value === undefined) return false;

  return DISABLED_VALUES.has(String(value).trim().toLowerCase());
}
