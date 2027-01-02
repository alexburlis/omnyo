import { createHash } from "node:crypto";
import path from "node:path";
import {
  defineRpcContract,
  type PluginApi,
  type MarkdownProps,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { inlineLocalAssets, type ReadLocalAsset } from "./assets.js";
import { MAX_PREVIEW_BYTES } from "./portable.js";
import { MAX_FENCE_CHARACTERS } from "./frame.js";
import { previewKind, requireRelativePreviewFile } from "./preview-path.js";
import { formatInlineVisReport, validateInlineVis } from "./validate.js";

export { requireRelativePreviewFile };

export { MAX_PREVIEW_BYTES };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveContainedPreviewPath(
  rootPath: string,
  relativeFile: string,
): string {
  const hostPath =
    path.win32.isAbsolute(rootPath) && !path.posix.isAbsolute(rootPath)
      ? path.win32
      : path.posix;

  const root = hostPath.resolve(rootPath);
  const absolute = hostPath.resolve(root, relativeFile);
  const relative = hostPath.relative(root, absolute);

  if (
    relative === ".." ||
    relative.startsWith(`..${hostPath.sep}`) ||
    hostPath.isAbsolute(relative)
  ) {
    throw new Error(`"file" must not escape its source: ${relativeFile}`);
  }

  return absolute;
}

function httpStatus(error: unknown): number | null {
  if (!isRecord(error)) {
    return null;
  }

  const status = error.status;

  return typeof status === "number" ? status : null;
}

const previewTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("workspace"),
      environmentId: z.string(),
      path: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("thread-storage"),
      threadId: z.string(),
      path: z.string(),
    })
    .strict(),
]);

type PreviewTarget = z.infer<typeof previewTargetSchema>;

interface PreviewRoot {
  rootPath: string;
  hostId: string;
}

export const inlineVisRpcContract = defineRpcContract({
  inlineAssets: {
    input: z
      .object({
        target: previewTargetSchema,
        content: z.string().max(MAX_PREVIEW_BYTES),
      })
      .strict(),
    output: z.object({ content: z.string() }).strict(),
  },
  preparePreview: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        file: z
          .string()
          .transform((value) => requireRelativePreviewFile(value)),
        source: z
          .string()
          .trim()
          .pipe(z.enum(["workspace", "thread-storage"]))
          .default("workspace"),
        embedAssets: z.boolean().optional(),
      })
      .strict(),
    output: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("not-found"), file: z.string() }).strict(),
      z
        .object({
          kind: z.literal("html"),
          file: z.string(),
          source: z.enum(["workspace", "thread-storage"]),
          target: previewTargetSchema,
          url: z.string(),
          content: z.string(),
          sha256: z.string(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("markdown"),
          file: z.string(),
          source: z.enum(["workspace", "thread-storage"]),
          target: previewTargetSchema,
          rootPath: z.string(),
          content: z.string(),
        })
        .strict(),
    ]),
  },
});

export const INLINE_VIS_VALIDATE_TOOL = "inline_vis_validate";

export const INLINE_VIS_AGENT_INSTRUCTIONS = `Prefer a native omnyo-ui JSON fence for adjustable values, live comparisons and choices to carry into a reply. Only the reader can add settings to an unsent draft. Use a self-contained HTML inline-vis fence unprompted when clearer than Markdown for measured charts (multiple series or over six points), timelines (5+ dates), sortable tables (over ten rows or 3+ options on 4+ dimensions), custom interactive diagrams or long audits. Prefer mermaid for simple flows, Markdown or native blocks for short results and Canvas for evolving dashboards when enabled. For UI, visual design, layout or interaction proposals, comparisons or questions, show a realistic mockup or clickable prototype before any question. Compare side by side. Give the answer and recommendation first. Use at most one visual per reply unless asked, with data from this work only. HTML can load HTTPS assets but cannot fetch, store data or return input. Use theme variables, content height (never 100vh) and under ${MAX_FENCE_CHARACTERS.toLocaleString("en-US")} characters. Close fences. For HTML or Markdown files put ::inline-vis{file="path"} alone on a line. Add source="thread-storage" for paths relative to $OMNYO_THREAD_STORAGE. Read the inline-vis skill for both formats. Validate every fence and directive with ${INLINE_VIS_VALIDATE_TOOL} and fix errors before sending.`;

export default async function plugin(api: PluginApi) {
  api.agents.registerTool({
    name: INLINE_VIS_VALIDATE_TOOL,
    description:
      "Check native omnyo-ui JSON controls and bindings, inline-vis HTML fences and ::inline-vis directives before sending: closed fences, size limit, blocked network, storage and frames, sibling-file references, script balance and directive attributes. Returns each problem with the line of its fence or directive.",
    parameters: z
      .object({
        markdown: z
          .string()
          .min(1)
          .max(MAX_FENCE_CHARACTERS * 4)
          .describe(
            "The draft reply or just its omnyo-ui and inline-vis blocks.",
          ),
      })
      .strict(),
    execute: ({ markdown }) =>
      formatInlineVisReport(validateInlineVis(markdown)),
  });

  api.agents.configure(() => ({
    tools: [INLINE_VIS_VALIDATE_TOOL],
    skills: ["inline-vis"],
    instructions: INLINE_VIS_AGENT_INSTRUCTIONS,
  }));

  const settings = api.settings.define({
    embedAssets: {
      type: "boolean",
      label: "Embed sibling assets in previews",
      description:
        "Inline relative images, stylesheets, media, and scripts into HTML previews so they render remotely.",
      default: true,
    },
  });

  let currentSettings = await settings.get();
  settings.onChange((next) => {
    currentSettings = next;
  });

  function assetReader(root: PreviewRoot): ReadLocalAsset {
    return async (file) => {
      const result = await api.sdk.files.read({
        path: resolveContainedPreviewPath(root.rootPath, file),
        rootPath: root.rootPath,
        hostId: root.hostId,
      });

      return {
        bytes: Buffer.from(result.content, result.contentEncoding),
        mimeType: result.mimeType ?? null,
      };
    };
  }

  async function threadStorageRoot(threadId: string): Promise<PreviewRoot> {
    const storage = await api.sdk.threads.storageLocation({ threadId });

    return { rootPath: storage.storageRootPath, hostId: storage.hostId };
  }

  async function targetRoot(target: PreviewTarget): Promise<PreviewRoot> {
    if (target.kind === "thread-storage") {
      return threadStorageRoot(target.threadId);
    }

    const environment = await api.sdk.environments.get({
      environmentId: target.environmentId,
    });

    const workspacePath =
      typeof environment?.path === "string" ? environment.path : null;

    const workspaceHostId =
      typeof environment?.hostId === "string" ? environment.hostId : null;

    if (!workspacePath || !workspaceHostId) {
      throw new Error(
        "This environment has no workspace path — inline-vis needs a live environment.",
      );
    }

    return { rootPath: workspacePath, hostId: workspaceHostId };
  }

  api.rpc.register(inlineVisRpcContract, {
    async inlineAssets({ target, content }) {
      const file = requireRelativePreviewFile(target.path);
      const root = await targetRoot(target);

      return {
        content: await inlineLocalAssets(content, {
          file,
          read: assetReader(root),
        }),
      };
    },
    async preparePreview({ threadId, file, source, embedAssets }) {
      let rootPath: string;
      let hostId: string;
      let target: NonNullable<MarkdownProps["experimental_document"]>["target"];

      if (source === "thread-storage") {
        ({ rootPath, hostId } = await threadStorageRoot(threadId));
        target = { kind: source, threadId, path: file };
      } else {
        const thread = await api.sdk.threads.get({
          threadId,
          include: "environment",
        });

        if (!("environment" in thread)) {
          throw new Error(
            "Thread environment was not returned — inline-vis needs a live environment.",
          );
        }

        const environment = thread.environment;

        const workspacePath =
          typeof environment?.path === "string" ? environment.path : null;

        if (!environment || !workspacePath) {
          throw new Error(
            "This thread has no workspace path — inline-vis needs a live environment.",
          );
        }

        const workspaceHostId =
          typeof environment?.hostId === "string" ? environment.hostId : null;

        if (!workspaceHostId) {
          throw new Error(
            "This thread's environment has no hostId — cannot read workspace files.",
          );
        }

        rootPath = workspacePath;
        hostId = workspaceHostId;
        target = { kind: source, environmentId: environment.id, path: file };
      }

      const absolutePath = resolveContainedPreviewPath(rootPath, file);

      let result;

      try {
        result = await api.sdk.files.read({
          path: absolutePath,
          rootPath,
          hostId,
        });
      } catch (error) {
        if (httpStatus(error) === 404) {
          return { kind: "not-found" as const, file };
        }

        throw error;
      }

      if (result.contentEncoding !== "utf8") {
        throw new Error(
          `Preview file is not valid UTF-8 text (encoding=${result.contentEncoding}).`,
        );
      }

      const sizeBytes = result.sizeBytes;

      if (sizeBytes > MAX_PREVIEW_BYTES) {
        throw new Error(
          `Preview file is too large (${sizeBytes} bytes; max ${MAX_PREVIEW_BYTES}).`,
        );
      }

      const kind = previewKind(file);

      if (kind === "markdown") {
        return {
          kind,
          file,
          source,
          target,
          rootPath,
          content: result.content,
        };
      }

      const encodedFile = file.split("/").map(encodeURIComponent).join("/");

      const url =
        target.kind === "thread-storage"
          ? `/api/v1/threads/${encodeURIComponent(threadId)}/thread-storage/files/${encodedFile}`
          : `/api/v1/environments/${encodeURIComponent(target.environmentId)}/files/${encodedFile}`;

      const shouldEmbed = embedAssets ?? currentSettings.embedAssets;

      const content = shouldEmbed
        ? await inlineLocalAssets(result.content, {
            file,
            read: assetReader({ rootPath, hostId }),
          })
        : result.content;

      const sha256 = createHash("sha256").update(content, "utf8").digest("hex");

      return {
        kind,
        file,
        source,
        target,
        url,
        content,
        sha256,
      };
    },
  });
}
