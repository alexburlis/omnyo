import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDeps } from "../../types.js";
import type { ProjectCommandWorkspace } from "../projects/project-workspace.js";
import { listProjectSkills, readProjectSkill } from "./skill-listing.js";

const mockResolveDeviceSkills = vi.hoisted(() => vi.fn(async () => []));

const mockCallHostRetryableOnlineRpc = vi.hoisted(() =>
  vi.fn(async () => ({
    content: "# Local skill",
    contentEncoding: "utf8",
    sha256: "abc",
  })),
);

vi.mock("./device-skills.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./device-skills.js")>()),
  resolveDeviceSkills: mockResolveDeviceSkills,
}));

vi.mock("../hosts/online-rpc.js", () => ({
  callHostOnlineRpcForWork: vi.fn(),
  callHostRetryableOnlineRpc: mockCallHostRetryableOnlineRpc,
}));

vi.mock("./shared-skills.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shared-skills.js")>()),
  resolveSharedSkills: vi.fn(async () => ({
    summaries: [
      {
        id: `skill_${createHash("sha256").update("shared").digest("hex")}`,
        name: "local-demo",
        description: "Local skill",
        provider: null,
        scope: "shared-project" as const,
        pluginId: null,
        filePath: "/repo/.agents/skills/local-demo/SKILL.md",
        manageable: false,
        registrySkillId: null,
      },
    ],
  })),
}));

beforeEach(() => {
  mockResolveDeviceSkills.mockClear();
  mockCallHostRetryableOnlineRpc.mockClear();
});

function makeDeps(): AppDeps {
  return {
    db: {},
    hub: { onChangedMessage: undefined },
    config: {
      dataDir: "/tmp/omnyo-skills-test",
      builtinSkillsRootPath: null,
      inheritedSkillsRootPaths: [],
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    providerRegistry: { list: () => [] },
    skillTreeRegistry: { resolve: () => undefined, list: () => [] },
  } as unknown as AppDeps;
}

const workspace = {
  hostId: "host-1",
  cwd: "/repo",
  ownerUserId: "user-1",
} as unknown as ProjectCommandWorkspace;

describe("skill-listing", () => {
  it("passes refresh=false to resolveDeviceSkills when listing project skills", async () => {
    const deps = makeDeps();
    const skills = await listProjectSkills(deps, { workspace });

    expect(skills.some((s) => s.name === "local-demo")).toBe(true);
    expect(mockResolveDeviceSkills).toHaveBeenCalledWith(
      deps,
      "host-1",
      "user-1",
      ["local-demo"],
      false,
    );
  });

  it("skips resolveDeviceSkills when readProjectSkill matches a local skill", async () => {
    const deps = makeDeps();
    const localId = `skill_${createHash("sha256").update("shared").digest("hex")}`;

    const result = await readProjectSkill(deps, {
      skillId: localId,
      path: "SKILL.md",
      workspace,
    });

    expect(result.content).toBe("# Local skill");
    expect(mockResolveDeviceSkills).not.toHaveBeenCalled();
    expect(mockCallHostRetryableOnlineRpc).toHaveBeenCalledTimes(1);
  });
});
