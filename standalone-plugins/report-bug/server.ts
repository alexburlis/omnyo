import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import {
  experimental_cliOutput,
  experimental_errorMessage,
  experimental_withCliError,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  BUG_REPORT_EMAIL_MAX_CHARS,
  MAX_RECENT_REPORT_RECEIPTS,
  bugReportEmailSchema,
  reportReceiptSchema,
  rpcContract,
  submitBugReportInputSchema,
  type BugContextSnapshot,
  type BugReportStatus,
  type ReportReceipt,
  type SubmitBugReportInput,
  type SubmitBugReportOutput,
} from "./src/contract.ts";
import { summarizeNote } from "./src/scrub.ts";
import {
  buildSentryFeedbackEnvelope,
  isSentrySettingDisabled,
  parseSentryDsn,
  resolveSentryTarget,
  sendSentryFeedbackEnvelope,
  type FetchLike,
  type ResolvedSentryTarget,
  type ServerBugReportContext,
  type ServerEnrichedPluginSummary,
  type ServerEnrichedThreadMetadata,
} from "./src/sentry.ts";

const KV_RECENT_REPORTS_KEY = "recentReports";

const KV_REMEMBERED_EMAIL_KEY = "rememberedEmail";

const recentReportsStorageSchema = z.array(reportReceiptSchema).max(MAX_RECENT_REPORT_RECEIPTS);

const dsnSettingSchema = z.string().refine(
  (raw) => {
    const trimmed = raw.trim();

    if (trimmed === "" || isSentrySettingDisabled(trimmed)) return true;

    return parseSentryDsn(trimmed) !== null;
  },
  {
    message: 'Enter a valid Sentry DSN URL, "off" to disable, or leave blank for default.',
  },
);

const emailSettingSchema = z.union([z.literal(""), bugReportEmailSchema]);

interface CliSendPayloadInput {
  message: string;
  email?: string;
  context: BugContextSnapshot;
  attachments: [];
}

export interface CreateReportBugPluginOptions {
  fetchImpl?: FetchLike;
  homeDir?: string;
}

function generateEventId(): string {
  return randomUUID().replaceAll("-", "");
}

function createCliContextSnapshot(): BugContextSnapshot {
  return {
    capturedAt: new Date().toISOString(),
    routePath: "/cli",
    routePattern: "/cli",
    queryKeys: [],
    view: "other",
    projectId: null,
    threadId: null,
    panel: null,
    surface: "web",
    viewport: { width: 1, height: 1, dpr: 1, isCompact: false },
    appearance: { colorScheme: "dark", themeClass: null },
    layout: { splitPaneCount: 0, openDialogCount: 0, sidebarVisible: false },
    clientRelease: {
      webRelease: null,
      sourceRevision: null,
      userAgentSummary: `omnyo-cli/node-${process.version}`,
    },
    recentErrors: [],
  };
}

export function createReportBugPlugin(options: CreateReportBugPluginOptions = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const homeDir = options.homeDir ?? homedir();

  return function plugin(api: PluginApi): void {
    const settings = api.settings.define({
      sentryDsn: {
        type: "string",
        label: "Sentry DSN",
        description:
          'Optional Sentry DSN for bug reports. Leave blank to use the server DSN or Omnyo default, or enter "off" to disable bug reporting.',
        experimental_placeholder: 'Leave blank for default, or enter "off" to disable',
        experimental_schema: dsnSettingSchema,
        default: "",
      },
      defaultEmail: {
        type: "string",
        label: "Default follow-up email",
        description: "Optional email pre-filled in the Report a bug dialog for follow-up.",
        experimental_placeholder: "you@example.com",
        experimental_schema: emailSettingSchema,
        default: "",
      },
      includeAutoScreenshotByDefault: {
        type: "boolean",
        label: "Include redacted viewport screenshot by default",
        description:
          "Automatically attach a privacy-redacted capture of the current view when opening Report a bug.",
        default: true,
      },
    });

    async function readReceipts(): Promise<ReportReceipt[]> {
      const stored = await api.storage.kv.get<ReportReceipt[]>(KV_RECENT_REPORTS_KEY);

      if (stored === undefined) return [];

      const parsed = recentReportsStorageSchema.safeParse(stored);

      return parsed.success ? parsed.data : [];
    }

    async function saveReceipt(receipt: ReportReceipt): Promise<void> {
      const current = await readReceipts();

      const next = [receipt, ...current.filter((r) => r.id !== receipt.id)].slice(
        0,
        MAX_RECENT_REPORT_RECEIPTS,
      );

      await api.storage.kv.set(KV_RECENT_REPORTS_KEY, next);
    }

    async function readDefaultEmail(): Promise<string> {
      const currentSettings = await settings.get();
      const settingEmail = currentSettings.defaultEmail.trim();

      if (settingEmail !== "") return settingEmail;

      const remembered = await api.storage.kv.get<string>(KV_REMEMBERED_EMAIL_KEY);

      return remembered?.trim() ?? "";
    }

    async function readSystemConfigSafe() {
      try {
        return await api.sdk.system.config();
      } catch (error) {
        api.log.warn(`Could not read system config: ${experimental_errorMessage(error)}`);

        return null;
      }
    }

    async function enrichThreadMetadata(
      threadId: string | null,
    ): Promise<ServerEnrichedThreadMetadata | null> {
      if (threadId === null) return null;

      try {
        const thread = await api.sdk.threads.get({ threadId });
        let environmentProvisionType: string | null = null;

        if (thread.environmentId !== null) {
          try {
            const environment = await api.sdk.environments.get({
              environmentId: thread.environmentId,
            });

            environmentProvisionType = environment.workspaceProvisionType;
          } catch {
            environmentProvisionType = null;
          }
        }

        // Only structural state fields are forwarded — never thread title, prompt text, or file paths.
        return {
          providerId: thread.providerId,
          status: thread.status,
          originKind: thread.originKind,
          originPluginId: thread.originPluginId,
          visibility: thread.visibility,
          archived: thread.archivedAt !== null,
          hasEnvironment: thread.environmentId !== null,
          environmentProvisionType,
          queuedMessageCount: thread.queuedMessageCount,
          activeBackgroundAgentCount: thread.activeBackgroundAgentCount,
        };
      } catch {
        return null;
      }
    }

    async function readInstalledPluginsSafe(): Promise<ServerEnrichedPluginSummary[]> {
      try {
        const { plugins } = await api.sdk.plugins.list();

        return plugins.slice(0, 100).map((entry) => ({
          id: entry.id,
          version: entry.version,
          status: entry.status,
          enabled: entry.enabled,
        }));
      } catch {
        return [];
      }
    }

    async function resolveTarget(pluginDsn: string): Promise<{
      resolution: ResolvedSentryTarget;
      appVersion: string;
      primaryHostPlatform: string | null;
    }> {
      const config = await readSystemConfigSafe();

      const resolution = resolveSentryTarget(pluginDsn, config?.diagnostics?.sentryDsn);

      return {
        resolution,
        appVersion: config?.appVersion ?? config?.diagnostics?.release ?? "unknown",
        primaryHostPlatform: config?.primaryHostPlatform ?? null,
      };
    }

    async function getStatus(): Promise<BugReportStatus> {
      const currentSettings = await settings.get();

      const [{ resolution }, defaultEmail, recentReports] = await Promise.all([
        resolveTarget(currentSettings.sentryDsn),
        readDefaultEmail(),
        readReceipts(),
      ]);

      return {
        configured: resolution.configured,
        disabledBySetting: !resolution.configured && resolution.reason === "disabled-by-setting",
        source: resolution.configured ? resolution.source : "disabled",
        defaultEmail: defaultEmail.slice(0, BUG_REPORT_EMAIL_MAX_CHARS),
        includeAutoScreenshotByDefault: currentSettings.includeAutoScreenshotByDefault,
        recentReports,
      };
    }

    async function submitReport(input: SubmitBugReportInput): Promise<SubmitBugReportOutput> {
      const currentSettings = await settings.get();

      const { resolution, appVersion, primaryHostPlatform } = await resolveTarget(
        currentSettings.sentryDsn,
      );

      if (!resolution.configured) {
        return { status: "disabled", reason: resolution.reason };
      }

      const eventId = input.eventId ?? generateEventId();

      const [thread, plugins] = await Promise.all([
        enrichThreadMetadata(input.context.threadId),
        readInstalledPluginsSafe(),
      ]);

      const serverContext: ServerBugReportContext = {
        client: input.context,
        server: {
          appVersion,
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          primaryHostPlatform,
        },
        thread,
        plugins,
      };

      const sentAt = new Date().toISOString();

      const envelope = buildSentryFeedbackEnvelope({
        eventId,
        dsn: resolution.target.dsn,
        release: appVersion,
        environment: "production",
        message: input.message,
        email: input.email,
        associatedEventId: input.associatedEventId,
        context: serverContext,
        attachments: input.attachments,
        homeDir,
        sentAtIso: sentAt,
      });

      const sendResult = await sendSentryFeedbackEnvelope(resolution.target, envelope, fetchImpl);

      if (!sendResult.ok) {
        throw new Error(
          sendResult.reason === "timeout"
            ? "Sentry did not answer in time. Try again."
            : `Could not deliver bug report to Sentry (${sendResult.detail}).`,
        );
      }

      if (input.email !== undefined) {
        await api.storage.kv.set(KV_REMEMBERED_EMAIL_KEY, input.email);
      }

      await saveReceipt({
        id: eventId,
        sentAt,
        view: input.context.view,
        routePattern: input.context.routePattern,
        screenshotCount: input.attachments.length,
        summary: summarizeNote(input.message),
        status: "sent",
      });

      api.realtime.publish("report-sent", {
        reportId: eventId,
        sentAt,
        attachmentCount: input.attachments.length,
      });

      return {
        status: "sent",
        reportId: eventId,
        sentAt,
        attachmentCount: input.attachments.length,
      };
    }

    api.rpc.register(rpcContract, {
      status: getStatus,
      submit: submitReport,
      saveEmail: async ({ email }) => {
        await api.storage.kv.set(KV_REMEMBERED_EMAIL_KEY, email);

        return { email };
      },
      clearHistory: async (): Promise<{ cleared: true }> => {
        await api.storage.kv.delete(KV_RECENT_REPORTS_KEY);

        return { cleared: true };
      },
    });

    api.cli.register({
      name: "report-bug",
      summary: "Inspect bug-report configuration, recent receipts, or send a bug report",
      commands: [
        {
          name: "status",
          summary: "Check bug-report Sentry target and recent receipts",
          usage: "omnyo report-bug status [--json]",
        },
        {
          name: "send",
          summary: "Send a bug report to Sentry",
          usage: 'omnyo report-bug send "<message>" [--email <addr>] [--json]',
        },
        {
          name: "history",
          summary: "List recent bug report receipts",
          usage: "omnyo report-bug history [--json]",
        },
      ],
      run: async (argv) =>
        experimental_withCliError(async () => {
          const parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            options: {
              email: { type: "string" },
              json: { type: "boolean", default: false },
            },
          });

          const [subcommand, ...rest] = parsed.positionals;
          const json = Boolean(parsed.values.json);

          if (subcommand === "status" && rest.length === 0) {
            const status = await getStatus();

            return experimental_cliOutput(status, {
              json,
              text: () =>
                `configured=${String(status.configured)} source=${status.source} recent=${status.recentReports.length}`,
            });
          }

          if (subcommand === "history" && rest.length === 0) {
            const receipts = await readReceipts();

            return experimental_cliOutput(
              { receipts },
              {
                json,
                text: () =>
                  receipts.length === 0
                    ? "No bug reports sent yet."
                    : receipts
                        .map(
                          (item) =>
                            `${item.id.slice(0, 8)}  ${item.sentAt}  [${item.view}]  ${item.summary}`,
                        )
                        .join("\n"),
              },
            );
          }

          if (subcommand === "send") {
            const rawMessage = rest.join(" ").trim();
            const rawEmail = parsed.values.email?.trim();

            const payloadInput: CliSendPayloadInput = {
              message: rawMessage,
              context: createCliContextSnapshot(),
              attachments: [],
            };

            if (rawEmail !== undefined && rawEmail !== "") {
              payloadInput.email = rawEmail;
            }

            const validated = submitBugReportInputSchema.parse(payloadInput);
            const result = await submitReport(validated);

            return experimental_cliOutput(result, {
              json,
              exitCode: result.status === "sent" ? 0 : 1,
              text: () =>
                result.status === "sent"
                  ? `Sent bug report ${result.reportId}`
                  : `Bug reports disabled (${result.reason})`,
            });
          }

          return {
            exitCode: 1,
            stderr:
              'Usage: omnyo report-bug <status|history|send "<message>"> [--email <addr>] [--json]',
          };
        }),
    });
  };
}

export default createReportBugPlugin();
