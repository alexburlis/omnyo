import type { PermissionMode, PromptMode } from "@omnyo/domain";
import { isPathWithinDirectory } from "@omnyo/process-utils";
import { promises as fs } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { ACP_FS_WRITE_METHOD } from "../bridge-protocol.js";
import {
  acpReadTextFileParamsSchema,
  acpWriteTextFileParamsSchema,
} from "../wire.js";
import type { AcpAgentRequestResponder } from "./agent-connection.js";

const MAX_CANONICAL_SYMLINK_HOPS = 40;

function isMissingPathError(error: unknown): boolean {
  const code =
    error instanceof Error && "code" in error ? error.code : undefined;

  return code === "ENOENT" || code === "ENOTDIR";
}

async function resolveCanonicalPath(
  targetPath: string,
): Promise<string | null> {
  let current = resolve(targetPath);
  const trailingSegments: string[] = [];
  let symlinkHops = 0;

  for (;;) {
    try {
      const canonical = await fs.realpath(current);

      return trailingSegments.length === 0
        ? canonical
        : resolve(canonical, ...trailingSegments.reverse());
    } catch (error) {
      if (!isMissingPathError(error)) {
        return null;
      }

      try {
        const stat = await fs.lstat(current);

        if (stat.isSymbolicLink()) {
          symlinkHops += 1;

          if (symlinkHops > MAX_CANONICAL_SYMLINK_HOPS) {
            return null;
          }

          const linkTarget = await fs.readlink(current);
          current = resolve(dirname(current), linkTarget);
          continue;
        }
      } catch (lstatError) {
        if (!isMissingPathError(lstatError)) {
          return null;
        }
      }

      const parent = dirname(current);

      if (parent === current) {
        return trailingSegments.length === 0
          ? current
          : resolve(current, ...trailingSegments.reverse());
      }

      trailingSegments.push(basename(current));
      current = parent;
    }
  }
}

async function isPathInsideRoots(
  targetPath: string,
  roots: string[],
): Promise<boolean> {
  const canonicalTarget = await resolveCanonicalPath(targetPath);

  if (canonicalTarget === null) {
    return false;
  }

  for (const root of roots) {
    const canonicalRoot = await resolveCanonicalPath(root);

    if (
      canonicalRoot !== null &&
      isPathWithinDirectory(canonicalRoot, canonicalTarget)
    ) {
      return true;
    }
  }

  return false;
}

function sliceFileContent(
  content: string,
  line: number | null | undefined,
  limit: number | null | undefined,
): string {
  if (line == null && limit == null) {
    return content;
  }

  const lines = content.split("\n");
  const startIndex = line == null ? 0 : Math.max(0, line - 1);
  const endIndex = limit == null ? lines.length : startIndex + limit;

  return lines.slice(startIndex, endIndex).join("\n");
}

export async function handleFsReadTextFile(
  params: unknown,
  responder: AcpAgentRequestResponder,
): Promise<void> {
  const parsed = acpReadTextFileParamsSchema.safeParse(params);

  if (!parsed.success) {
    responder.error(-32602, "Invalid fs/read_text_file params");

    return;
  }

  try {
    const content = await fs.readFile(parsed.data.path, "utf8");
    responder.result({
      content: sliceFileContent(content, parsed.data.line, parsed.data.limit),
    });
  } catch (error) {
    responder.error(
      -32603,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export async function handleFsWriteTextFile(args: {
  policy: {
    permissionMode: PermissionMode;
    promptMode?: PromptMode | undefined;
    workspaceWriteRoots: string[];
  };
  params: unknown;
  responder: AcpAgentRequestResponder;
  emitFsWrite: (params: Record<string, unknown>) => void;
}): Promise<void> {
  const { policy, params, responder, emitFsWrite } = args;
  const parsed = acpWriteTextFileParamsSchema.safeParse(params);

  if (!parsed.success) {
    responder.error(-32602, "Invalid fs/write_text_file params");

    return;
  }

  if (
    (policy.permissionMode !== "full" || policy.promptMode === "plan") &&
    !(await isPathInsideRoots(parsed.data.path, policy.workspaceWriteRoots))
  ) {
    responder.error(
      -32000,
      `File writes outside the workspace are denied by Omnyo's ${
        policy.promptMode === "plan"
          ? "plan mode"
          : `${policy.permissionMode} permission mode`
      }: ${parsed.data.path}`,
    );

    return;
  }

  try {
    let oldText: string | undefined;

    try {
      oldText = await fs.readFile(parsed.data.path, "utf8");
    } catch {
      oldText = undefined;
    }

    await fs.mkdir(dirname(parsed.data.path), { recursive: true });
    await fs.writeFile(parsed.data.path, parsed.data.content, "utf8");

    emitFsWrite({
      path: parsed.data.path,
      kind: oldText === undefined ? "add" : "update",
      ...(oldText === undefined ? {} : { oldText }),
      content: parsed.data.content,
    });
    responder.result({});
  } catch (error) {
    responder.error(
      -32603,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export { ACP_FS_WRITE_METHOD };
