import {
  hasRef,
  readBranchRelation,
  readDefaultBranchRefs,
  resolveDefaultBaseBranch,
  runGit,
} from "omnyo-environment-provider-host/git";
import type { WorktreeBaseBranch } from "../contract.js";

interface RemoteBranch {
  name: string;
  branch: string;
}

export type ResolvedWorktreeBaseBranch =
  | { kind: "ref"; ref: string }
  | {
      kind: "remote";
      ref: string;
      name: string;
      remote: RemoteBranch | null;
      fetchFailureFallback: boolean;
    };

async function configuredRemote(
  sourcePath: string,
  branch: string,
  signal: AbortSignal | undefined,
): Promise<RemoteBranch | null> {
  const remotes = await runGit(["remote"], {
    cwd: sourcePath,
    ...(signal !== undefined ? { signal } : {}),
  });

  const name = remotes.stdout
    .split("\n")
    .filter(
      (remote) =>
        branch.startsWith(`${remote}/`) && branch.length > remote.length + 1,
    )
    .sort((left, right) => right.length - left.length)[0];

  return name ? { name, branch: branch.slice(name.length + 1) } : null;
}

function remoteBaseBranch(
  name: string,
  remote: RemoteBranch | null,
  fetchFailureFallback: boolean,
): ResolvedWorktreeBaseBranch {
  return {
    kind: "remote",
    name,
    ref: `refs/remotes/${name}`,
    remote,
    fetchFailureFallback,
  };
}

async function resolveNamedBaseBranch(
  sourcePath: string,
  name: string,
  signal: AbortSignal | undefined,
): Promise<ResolvedWorktreeBaseBranch> {
  if (name.startsWith("refs/")) return { kind: "ref", ref: name };

  if (name.includes("/")) {
    const [remote, hasTrackingRef] = await Promise.all([
      configuredRemote(sourcePath, name, signal),
      hasRef(sourcePath, `refs/remotes/${name}`),
    ]);

    if (remote || hasTrackingRef || name.startsWith("origin/"))
      return remoteBaseBranch(name, remote, false);
  }

  const remoteBranch = `origin/${name}`;

  const [hasLocalBranch, hasRemoteBranch] = await Promise.all([
    hasRef(sourcePath, `refs/heads/${name}`),
    hasRef(sourcePath, `refs/remotes/${remoteBranch}`),
  ]);

  if (!hasRemoteBranch) return { kind: "ref", ref: name };

  const localBranch = hasLocalBranch ? name : undefined;

  const resolved = resolveDefaultBaseBranch({
    defaultBranch: localBranch ?? null,
    originDefaultBranch: remoteBranch,
    defaultBranchRelation:
      (await readBranchRelation(sourcePath, localBranch, remoteBranch)) ?? null,
  });

  return resolved === remoteBranch
    ? remoteBaseBranch(
        remoteBranch,
        await configuredRemote(sourcePath, remoteBranch, signal),
        true,
      )
    : { kind: "ref", ref: name };
}

export async function resolveWorktreeBaseBranch(
  sourcePath: string,
  requested: WorktreeBaseBranch,
  signal?: AbortSignal,
): Promise<ResolvedWorktreeBaseBranch | null> {
  if (requested.kind === "named") {
    return resolveNamedBaseBranch(sourcePath, requested.name, signal);
  }

  const refs = await readDefaultBranchRefs(sourcePath);
  const originDefaultBranch = refs.originDefaultBranch ?? null;

  const resolved = resolveDefaultBaseBranch({
    defaultBranch: refs.defaultBranch ?? null,
    defaultBranchRelation: refs.defaultBranchRelation ?? null,
    originDefaultBranch,
  });

  return resolved && resolved !== (refs.defaultBranch ?? null)
    ? remoteBaseBranch(
        resolved,
        await configuredRemote(sourcePath, resolved, signal),
        true,
      )
    : null;
}
