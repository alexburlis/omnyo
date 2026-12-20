import { cliCommand, defineCli, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { planRunChannel } from "./plan-contract";
import {
  formatValidationReport,
  resolveLocalFileCardPath,
  validateInlineUiWithHost,
  type LocalFileCheckResult,
} from "./validate";

export const INLINE_UI_AGENT_INSTRUCTIONS = `Lead with a one-sentence answer or decision, bolding keywords. Default to concise Markdown (headings, bold list leads, tables, inline code, links, inline images). Widgets only for clarity or required workflows.

One ::name{key="value"} line per widget, no body or closer. Plain text inside. Keep links, Markdown, backticks and @thread mentions outside. Never invent values, states, dates, units, or completion.

Fields (inline-ui skill for examples)
file-card — title href path meta kind. Required for saved plans, key deliverables and downloads. Verify files on this chat’s machine first. Match href and path if both supplied.
status-table — label columns labels values tones details note. Only when color clarifies status in 2–3 short plain-text columns, one per attribute, | between rows. Otherwise use Markdown.
metric-row — labels values details (1–4 metrics)
ordered-steps — label labels details states refs asof note. Steps in labels only. Explicit states only (pending queued running done waiting blocked failed unknown).
comparison-bars — label labels values series values2 series2 unit note
mini-chart — label values labels kind tone unit note
progress — label value max note
callout — title text tone (at most one important action or note)
inline-badge — text tone
tone/tones — neutral info positive warning negative muted (aliases success error note).

Before sending, validate every directive and every status-table/file-card fence with inline_ui_validate or, if unavailable, omnyo inline-ui validate --markdown "<draft>" or --markdown-stdin for one directive. Fix all errors or use Markdown.`;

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
