import { and, eq, ne, sql } from "drizzle-orm";
import {
  isHostPathWithin,
  joinHostPath,
  normalizeHostPath,
} from "@omnyo/domain";
import { environments, privateEnvironmentFilter } from "@omnyo/db";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { findHostDataDir } from "../lib/entity-lookup.js";

export function workspaceRootsOverlap(
  deps: Pick<AppDeps, "hub">,
  hostId: string,
  left: string,
  right: string,
) {
  function rootKey(path: string) {
    const key = (normalizeHostPath(path) ?? path)
      .normalize("NFC")
      .toLowerCase();

    return deps.hub.getDaemonPlatformForHost(hostId) === "darwin"
      ? key.replace(/^\/(?=(?:var|tmp|etc)(?:\/|$))/u, "/private/")
      : key;
  }

  const a = rootKey(left);
  const b = rootKey(right);

  return (
    isHostPathWithin({ rootPath: a, candidatePath: b }) ||
    isHostPathWithin({ rootPath: b, candidatePath: a })
  );
}

export function assertPublicWorkspaceRoots(
  deps: Pick<AppDeps, "hub" | "db">,
  hostId: string,
  paths: string[],
) {
  const { db } = deps;
  const dataDir = findHostDataDir(deps, hostId);

  const reserved =
    dataDir &&
    joinHostPath({ rootPath: dataDir, relativePath: "private-empty" });

  const roots = db
    .select({
      path: environments.path,
      retained: sql<
        string | null
      >`json_extract(${environments.resource}, '$.directory.path')`,
    })
    .from(environments)
    .where(
      and(
        eq(environments.hostId, hostId),
        privateEnvironmentFilter,
        ne(environments.status, "destroyed"),
      ),
    )
    .all()
    .flatMap(({ path, retained }) => [path, retained]);

  if (reserved) roots.push(reserved);

  if (
    roots.some(
      (root) =>
        root &&
        paths.some((path) => workspaceRootsOverlap(deps, hostId, path, root)),
    )
  )
    throw new ApiError(
      409,
      "invalid_request",
      "Choose a repository outside reserved workspace storage.",
    );
}
