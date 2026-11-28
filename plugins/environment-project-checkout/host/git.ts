import fs from "node:fs/promises";
import {
  getCheckoutRef as getHostCheckoutRef,
  getWorkspaceGitOperation,
  hasRef,
  hasUncommittedChanges,
} from "omnyo-environment-provider-host/git";
import type { GitCheckoutRef } from "../contract.js";

export { getWorkspaceGitOperation, hasUncommittedChanges };

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);

    return true;
  } catch {
    return false;
  }
}

export async function getCheckoutRef(cwd: string): Promise<GitCheckoutRef> {
  return getHostCheckoutRef(cwd, { requireWorkTree: true });
}

export async function locateBranch(
  cwd: string,
  name: string,
): Promise<"local" | "origin" | "missing"> {
  if (await hasRef(cwd, `refs/heads/${name}`)) {
    return "local";
  }

  if (await hasRef(cwd, `refs/remotes/origin/${name}`)) {
    return "origin";
  }

  return "missing";
}
