import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import {
  experimental_defineHostEntry,
  experimental_killProcessesWithCwdUnder,
} from "@omnyo/plugin-sdk/host";
import { personalWorkspaceHostContract } from "./contract.js";
import {
  allowedWorkspaceRoots,
  assertRemovableWorkspacePath,
  PersonalWorkspacePathError,
  resolveWorkspacePath,
} from "./host/paths.js";
import { provisionEmpty, retireEmpty } from "./host/protected-empty.js";
import { removeTree } from "./host/remove-tree.js";

async function inspectTarget(
  target: string,
): Promise<{ exists: boolean; isSymlink: boolean }> {
  try {
    const entry = await lstat(target);

    return { exists: true, isSymlink: entry.isSymbolicLink() };
  } catch {
    return { exists: false, isSymlink: false };
  }
}

async function assertRealParentAllowed(args: {
  dataDir: string;
  target: string;
}): Promise<void> {
  const realParent = await realpath(path.dirname(args.target)).catch(
    () => null,
  );

  if (realParent === null) {
    return;
  }

  const realRoots = (
    await Promise.all(
      allowedWorkspaceRoots(args.dataDir).map((root) =>
        realpath(root).catch(() => null),
      ),
    )
  ).filter((root): root is string => root !== null);

  if (!realRoots.includes(realParent)) {
    throw new PersonalWorkspacePathError(
      `Refusing to remove a path outside the personal workspace roots: ${args.target}`,
    );
  }
}

export function createPersonalWorkspaceHostEntry() {
  return experimental_defineHostEntry({
    contract: personalWorkspaceHostContract,
    handlers: {
      protectedEmpty({ key, previous }, context) {
        return provisionEmpty(
          context.experimental_paths.dataDir,
          key,
          previous,
        );
      },
      retireProtectedEmpty({ key, previous }, context) {
        return retireEmpty(context.experimental_paths.dataDir, key, previous);
      },
      async createWorkspace(input, context) {
        const target = resolveWorkspacePath({
          dataDir: context.experimental_paths.dataDir,
          pathKey: input.pathKey,
        });

        await mkdir(target, { recursive: true });

        return { path: target };
      },

      async removeWorkspace(input, context) {
        const target =
          input.path === null
            ? resolveWorkspacePath({
                dataDir: context.experimental_paths.dataDir,
                pathKey: input.pathKey,
              })
            : assertRemovableWorkspacePath({
                dataDir: context.experimental_paths.dataDir,
                path: input.path,
              });

        const inspection = await inspectTarget(target);

        if (inspection.isSymlink) {
          throw new PersonalWorkspacePathError(
            `Refusing to remove a symlink workspace path: ${target}`,
          );
        }

        if (inspection.exists) {
          await assertRealParentAllowed({
            dataDir: context.experimental_paths.dataDir,
            target,
          });
          await experimental_killProcessesWithCwdUnder({
            directories: [target],
          });
        }

        await removeTree(target);

        return { removed: inspection.exists };
      },
    },
  });
}

export default createPersonalWorkspaceHostEntry();
