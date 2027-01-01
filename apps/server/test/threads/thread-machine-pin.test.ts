import { describe, expect, it } from "vitest";
import type { CreateThreadEnvironmentArgs } from "@omnyo/server-contract";
import { pendingThreadStartContextSchema } from "../../src/services/threads/dispatch-attempt.js";
import { requestedMachineChoice } from "../../src/services/threads/thread-create-request.js";

const managedWorkspace = {
  type: "managed-worktree",
  baseBranch: { kind: "default" },
} as const;

const cases: readonly {
  name: string;
  environment: CreateThreadEnvironmentArgs;
  choice: ReturnType<typeof requestedMachineChoice>;
}[] = [
  {
    name: "project default",
    environment: { type: "project-default" },
    choice: "default",
  },
  {
    name: "host named without a choice",
    environment: {
      type: "host",
      hostId: "host_a",
      workspace: managedWorkspace,
    },
    choice: "fixed",
  },
  {
    name: "host named as the composer default",
    environment: {
      type: "host",
      hostId: "host_a",
      workspace: managedWorkspace,
      machineChoice: "default",
    },
    choice: "default",
  },
  {
    name: "host chosen explicitly",
    environment: {
      type: "host",
      hostId: "host_a",
      workspace: managedWorkspace,
      machineChoice: "explicit",
    },
    choice: "explicit",
  },
  {
    name: "personal workspace without a host",
    environment: { type: "host", workspace: { type: "personal" } },
    choice: "default",
  },
  {
    name: "provider on a named machine",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_a" },
      inputs: null,
    },
    choice: "fixed",
  },
  {
    name: "provider on the default machine",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_a" },
      inputs: null,
      machineChoice: "default",
    },
    choice: "default",
  },
  {
    name: "provider without a machine",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      inputs: null,
    },
    choice: "default",
  },
  {
    name: "provider on an explicitly selected machine",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_a" },
      machineChoice: "explicit",
      inputs: null,
    },
    choice: "explicit",
  },
  {
    name: "provisioning a new machine",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "new", machineProviderId: "test", inputs: null },
      machineChoice: "explicit",
      inputs: null,
    },
    choice: "fixed",
  },
  {
    name: "reused environment",
    environment: { type: "reuse", environmentId: "env_a" },
    choice: "fixed",
  },
];

describe("requestedMachineChoice", () => {
  it.each(cases)("$name", ({ environment, choice }) => {
    expect(requestedMachineChoice(environment)).toBe(choice);
  });
});

describe("pendingThreadStartContextSchema", () => {
  it("treats a waiting chat saved before pins existed as pinned", () => {
    const parsed = pendingThreadStartContextSchema.parse({
      environmentIntent: {
        type: "provider",
        environmentProviderId: "git-worktree",
        machine: { type: "existing", hostId: "host_a" },
        inputs: null,
      },
      fork: null,
      startedOnBehalfOf: null,
      titleProvided: false,
    });

    expect(parsed.machinePinned).toBe(true);
  });
});
