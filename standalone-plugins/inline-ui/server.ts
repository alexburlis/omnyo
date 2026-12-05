import { cliCommand, defineCli, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { planRunChannel } from "./plan-contract";
import {
  formatValidationReport,
  resolveLocalFileCardPath,
  validateInlineUiWithHost,
  type LocalFileCheckResult,
} from "./validate";

export const INLINE_UI_AGENT_INSTRUCTIONS = `Use standard Markdown by default for replies: open with the answer or decision in one plain sentence with key words in bold, then use headings, concise lists with bold lead terms, standard Markdown tables, inline code, clickable links, and standard Markdown images (which render with native click-to-open previews). Use Inline UI blocks selectively only when a specialized widget clearly improves on standard Markdown or an Omnyo workflow expects one: ::file-card for saved plan documents (required for plan actions) or key deliverables/downloads after verifying the file exists on this chat's machine; ::mini-chart, ::comparison-bars, ::progress, ::metric-row, explicit ::ordered-steps, or at most one ::callout for a high-signal action or note; and ::status-table only when colored status pills add clarity and every cell is short plain text (use a standard Markdown table whenever cells need inline code, backticks, links, @thread mentions, or more than 3 columns). Before sending any reply containing an Inline UI directive or status-table/file-card fence, validate the draft blocks with inline_ui_validate (or run omnyo inline-ui validate --markdown "<draft>", or --markdown-stdin for a single directive line, if the tool is unavailable), and fix every error — or fall back to standard Markdown — before sending.

Inline UI directive syntax (one complete line ending in "}"; no body and no closing :: line; read the inline-ui skill for full examples):
- ::status-table{label="…" columns="Item|Result|Detail" labels="A|B" values="Passed|Skipped" tones="positive|muted" details="…|…" note="…"} — each attribute is one whole column and | moves to the next row (never pack multiple cells per row into labels); columns takes 2 or 3 headers.
- ::file-card{title="…" href="/absolute/or/workspace/path" meta="…" kind="file|download|link"} — path is accepted in place of href, and both must agree if supplied.
- ::metric-row{labels="A|B" values="1|2" details="…|…"} — 1 to 4 metrics.
- ::ordered-steps{label="…" labels="Step 1|Step 2" details="…|…" states="done|pending" refs="…|…" asof="…" note="…"} — steps go in labels, never items or steps; valid states: pending, queued, running, done, waiting, blocked, failed, unknown.
- ::comparison-bars{label="…" labels="A|B" values="3,5" series="Series 1" values2="4,6" series2="Series 2" unit="…" note="…"}
- ::mini-chart{label="…" values="1,2,3" labels="T1|T2|T3" kind="line|bar" tone="neutral" unit="…" note="…"}
- ::progress{label="…" value="4" max="10" note="…"}
- ::callout{title="…" text="Message goes here." tone="info|positive|warning|negative|neutral|muted"}
- ::inline-badge{text="…" tone="positive"}

Every tone and tones entry must be neutral, info, positive, warning, negative, or muted (aliases: success, error, note). Text inside directives is plain: Markdown punctuation, backticks, links, and @thread mentions print literally, so keep them in ordinary Markdown instead. Never invent values, states, dates, units, or completion.`;

function makeLocalPathChecker(
  api: PluginApi,
  threadId: string | undefined,
): (hrefs: readonly string[]) => Promise<ReadonlyMap<string, LocalFileCheckResult>> {
  return async (hrefs) => {
    const results = new Map<string, LocalFileCheckResult>();

    if (!threadId) {
      for (const href of hrefs) {
        results.set(href, {
          unavailable: "No chat context available to verify local file paths.",
        });
      }

      return results;
    }

    try {
      const thread = await api.sdk.threads.get({ threadId });

      if (!thread.environmentId) {
        for (const href of hrefs) {
          results.set(href, {
            unavailable: "This chat has no workspace environment to verify local file paths.",
          });
        }

        return results;
      }

      const environment = await api.sdk.environments.get({ environmentId: thread.environmentId });
      const resolvedEntries: Array<readonly [string, string]> = [];

      for (const href of hrefs) {
        const checkedPath = resolveLocalFileCardPath(environment.path, href);

        if (checkedPath === null) {
          results.set(href, {
            unavailable: "Workspace path is not ready to resolve relative file paths.",
          });
          continue;
        }

        resolvedEntries.push([href, checkedPath]);
      }

      if (resolvedEntries.length === 0) return results;

      const uniquePaths = [...new Set(resolvedEntries.map(([, checkedPath]) => checkedPath))];

      const { existence } = await api.sdk.hosts.pathsExist({
        hostId: environment.hostId,
        paths: uniquePaths,
      });

      for (const [href, checkedPath] of resolvedEntries) {
        const exists = existence[checkedPath];

        if (exists === undefined) {
          results.set(href, {
            unavailable: "The machine did not report the local file.",
          });
          continue;
        }

        results.set(href, { exists, checkedPath });
      }
    } catch {
      for (const href of hrefs) {
        if (!results.has(href)) {
          results.set(href, {
            unavailable: "File existence check could not reach the chat's machine.",
          });
        }
      }
    }

    return results;
  };
}

export default function plugin(api: PluginApi) {
  api.agents.registerTool({
    name: "inline_ui_validate",
    description:
      "Validate Inline UI blocks (::status-table, ::file-card, ::metric-row, ::mini-chart, ::comparison-bars, ::ordered-steps, ::callout, ::inline-badge, ::progress, or status-table/file-card fences) before sending a reply.",
    parameters: z.object({
      markdown: z
        .string()
        .min(1)
        .max(200_000)
        .describe("Draft reply or Inline UI block snippet to validate before sending."),
    }),
    presentation: {
      label: { pending: "Validating Inline UI blocks", completed: "Validated Inline UI blocks" },
      icon: { glyph: "ChartNoAxesCombined" },
    },
    async execute(input, context) {
      const result = await validateInlineUiWithHost(
        input.markdown,
        makeLocalPathChecker(api, context.threadId),
      );

      return JSON.stringify(result);
    },
  });

  api.cli.register(
    defineCli({
      name: "inline-ui",
      summary: "Validate Inline UI blocks before sending",
      commands: {
        validate: cliCommand({
          summary: "Validate Inline UI directives and record fences in Markdown text",
          options: {
            markdown: {
              type: "string",
              required: true,
              stdin: true,
              description:
                "Draft reply or Inline UI snippet (use --markdown for multiline drafts, or --markdown-stdin for one single directive line)",
            },
            chat: {
              type: "string",
              description:
                "Target chat ID for local file-card checks; defaults to the invoking chat",
            },
            json: {
              type: "boolean",
              description: "Print structured JSON",
            },
          },
          async run(input, context) {
            const targetThreadId =
              !input.options.chat || input.options.chat === "."
                ? context.threadId
                : input.options.chat;

            const result = await validateInlineUiWithHost(
              input.options.markdown,
              makeLocalPathChecker(api, targetThreadId),
            );

            return {
              exitCode: result.ok ? 0 : 1,
              stdout: input.options.json ? JSON.stringify(result) : formatValidationReport(result),
            };
          },
        }),
      },
    }),
  );

  api.agents.configure(() => ({
    tools: ["inline_ui_validate"],
    skills: ["inline-ui"],
    instructions: INLINE_UI_AGENT_INSTRUCTIONS,
  }));

  const relay = ({
    thread,
  }: {
    thread: { id: string; parentThreadId: string | null; originPluginId: string | null };
  }) => {
    if (thread.originPluginId === "pursue")
      api.realtime.publish(planRunChannel, {
        threadId: thread.id,
        parentThreadId: thread.parentThreadId,
      });
  };

  api.events.on("thread.created", relay);
  api.events.on("thread.active", relay);
  api.events.on("thread.idle", relay);
  api.events.on("thread.failed", relay);
  api.events.on("thread.archived", relay);
  api.events.on("thread.unarchived", relay);
  api.events.on("thread.deleted", relay);
}
