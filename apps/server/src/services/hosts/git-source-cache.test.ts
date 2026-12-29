import { describe, expect, it, vi } from "vitest";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../../../test/helpers/seed.js";
import { registerHostRpcResponder } from "../../../test/helpers/host-rpc.js";
import { withTestHarness } from "../../../test/helpers/test-app.js";
import {
  inspectGitSourceCached,
  listBranchOptionsCached,
} from "./git-source-cache.js";

describe("git-source-cache", () => {
  it("invalidates only the affected repo on git-refs-changed and project-sources-changed", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-git-source-cache",
      });

      const repoA = "/tmp/repo-a";
      const repoB = "/tmp/repo-b";

      const { project: projectA } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: repoA,
      });

      const envA = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: projectA.id,
        path: repoA,
      });

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "host.inspect_git_source") {
            return {
              ok: true,
              result: {
                checkout: {
                  kind: "branch",
                  branchName: "main",
                  headSha: null,
                },
                defaultBranch: "main",
                defaultBranchRelation: null,
                isWorktree: false,
                hasUncommittedChanges: false,
                operation: { kind: "none" },
                originDefaultBranch: "origin/main",
              },
            };
          }

          if (request.command.type === "host.list_branch_options") {
            return {
              ok: true,
              result: {
                branches: ["main"],
                branchesTruncated: false,
                remoteBranches: [],
                remoteBranchesTruncated: false,
                selectedBranch: null,
              },
            };
          }

          throw new Error(`Unexpected RPC ${request.command.type}`);
        },
      });

      const countFor = (type: string, repoPath: string) =>
        responder.requests.filter(
          (req) =>
            req.command.type === type &&
            "path" in req.command &&
            req.command.path === repoPath,
        ).length;

      await Promise.all([
        inspectGitSourceCached(harness.deps, {
          hostId: host.id,
          path: repoA,
          remoteRefresh: "background",
        }),
        inspectGitSourceCached(harness.deps, {
          hostId: host.id,
          path: repoB,
          remoteRefresh: "background",
        }),
        listBranchOptionsCached(harness.deps, {
          hostId: host.id,
          path: repoA,
          limit: 20,
        }),
        listBranchOptionsCached(harness.deps, {
          hostId: host.id,
          path: repoB,
          limit: 20,
        }),
      ]);

      expect(countFor("host.inspect_git_source", repoA)).toBe(1);
      expect(countFor("host.inspect_git_source", repoB)).toBe(1);
      expect(countFor("host.list_branch_options", repoA)).toBe(1);
      expect(countFor("host.list_branch_options", repoB)).toBe(1);

      harness.hub.notifyEnvironment(envA.id, ["git-refs-changed"], {
        kind: "all",
      });

      await Promise.all([
        inspectGitSourceCached(harness.deps, {
          hostId: host.id,
          path: repoA,
          remoteRefresh: "background",
        }),
        inspectGitSourceCached(harness.deps, {
          hostId: host.id,
          path: repoB,
          remoteRefresh: "background",
        }),
        listBranchOptionsCached(harness.deps, {
          hostId: host.id,
          path: repoA,
          limit: 20,
        }),
        listBranchOptionsCached(harness.deps, {
          hostId: host.id,
          path: repoB,
          limit: 20,
        }),
      ]);

      expect(countFor("host.inspect_git_source", repoA)).toBe(2);
      expect(countFor("host.list_branch_options", repoA)).toBe(2);
      expect(countFor("host.inspect_git_source", repoB)).toBe(1);
      expect(countFor("host.list_branch_options", repoB)).toBe(1);

      harness.hub.notifyProject(projectA.id, ["project-sources-changed"], {
        kind: "all",
      });

      await Promise.all([
        inspectGitSourceCached(harness.deps, {
          hostId: host.id,
          path: repoA,
          remoteRefresh: "background",
        }),
        inspectGitSourceCached(harness.deps, {
          hostId: host.id,
          path: repoB,
          remoteRefresh: "background",
        }),
      ]);

      expect(countFor("host.inspect_git_source", repoA)).toBe(3);
      expect(countFor("host.inspect_git_source", repoB)).toBe(1);
    });
  });

  it("serves stale branch options while revalidating in the background", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      await withTestHarness(async (harness) => {
        const start = 1_800_000_000_000;
        vi.setSystemTime(start);

        const { host, session } = seedHostSession(harness.deps, {
          id: "host-git-source-swr",
        });

        let branchName = "main";

        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            if (request.command.type !== "host.list_branch_options") {
              throw new Error(`Unexpected RPC ${request.command.type}`);
            }

            return {
              ok: true,
              result: {
                branches: [branchName],
                branchesTruncated: false,
                remoteBranches: [],
                remoteBranchesTruncated: false,
                selectedBranch: null,
              },
            };
          },
        });

        const first = await listBranchOptionsCached(harness.deps, {
          hostId: host.id,
          path: "/tmp/repo-swr",
          limit: 20,
        });

        expect(first.branches).toEqual(["main"]);

        branchName = "next";
        vi.setSystemTime(start + 15_001);

        const stale = await listBranchOptionsCached(harness.deps, {
          hostId: host.id,
          path: "/tmp/repo-swr",
          limit: 20,
        });

        expect(stale.branches).toEqual(["main"]);

        await vi.waitFor(async () => {
          expect(responder.requests.length).toBe(2);

          const fresh = await listBranchOptionsCached(harness.deps, {
            hostId: host.id,
            path: "/tmp/repo-swr",
            limit: 20,
          });

          expect(fresh.branches).toEqual(["next"]);
        });
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
