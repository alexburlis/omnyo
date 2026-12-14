// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { ProfileIntake } from "./profile-intake.js";
import type {
  profileRpcContract,
  ProfilePreview,
  ProfileReceipt,
} from "./profile-contract.js";
import { inspectProfileSource } from "./profile-package.js";

afterEach(cleanup);

const projects = [{ id: "web", name: "Web" }];

const assignment = {
  projectId: "web",
  projectName: "Web",
  assignmentId: "a1",
  revision: 1,
  generation: 1,
};

const profile = {
  name: "Reports",
  profileId: "p1",
  handle: "reports",
  revision: 2,
  assignments: [assignment],
};

const receipt: ProfileReceipt = {
  kind: "profile",
  profileId: "p2",
  assignmentId: "a2",
  generation: 1,
  projectId: "web",
  handle: "reports-web",
  revision: 1,
  disabled: true,
  receiptId: "saved",
  packageDigest: "af".repeat(32),
};

const button = (name: string) => screen.getByRole("button", { name });

const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function setup(lost = false) {
  vi.stubGlobal("crypto", webcrypto);
  const saves = vi.fn();

  const api = renderSlot<
    { projects: typeof projects },
    typeof profileRpcContract
  >(
    { component: ProfileIntake },
    { projects },
    {
      rpc: {
        workflow_profile_options: () => [{ ...profile, history: [] }],
        workflow_profile_inspect: async (input) =>
          (await inspectProfileSource(input)).manifest,
        workflow_profile_review: async (input) => {
          if (input.source.kind === "rollback")
            throw new Error("Unexpected source");

          const { manifest, packageDigest } = await inspectProfileSource(
            input.source,
          );

          const editing = input.target.kind === "update";
          const selected = input.choices.role ?? null;

          const changes: ProfilePreview["changes"] = editing
            ? [
                {
                  field: "role",
                  base: "First",
                  local: "Local edit",
                  incoming: manifest.profile.role,
                  conflict: true,
                  selected,
                },
              ]
            : [];

          return {
            reviewId: "review",
            digest: "ab".repeat(32),
            packageDigest,
            manifest,
            source: input.source.kind,
            proposed: {
              ...manifest,
              profile: {
                ...manifest.profile,
                name: "Reports",
                handle:
                  input.target.kind === "update"
                    ? profile.handle
                    : input.target.handle,
              },
            },
            current: editing ? profile : null,
            changes,
            collision:
              input.target.kind !== "update" &&
              input.target.handle === "reports"
                ? { ...profile, role: "Local edit" }
                : null,
            previous: null,
            projectName: "Web",
            unavailable: [],
            workflowCapabilities: [],
            missingSkills: [],
          };
        },
        workflow_install: (input) => {
          saves(input);

          if (lost) throw new Error("Disconnected");

          return receipt;
        },
        workflow_profile_status: () => receipt,
        workflow_profile_export: () => ({
          text: "{}",
          packageDigest: receipt.packageDigest,
        }),
      },
    },
  );

  fireEvent.click(button("Import or export a profile"));
  choose("Destination project", "web");
  await screen.findByRole("option", { name: /Update Reports/ });

  return { api, saves };
}

function upload(role = "Group reports by symptom.") {
  const file = {
    name: "role.md",
    size: role.length,
    arrayBuffer: async () => new TextEncoder().encode(role).buffer,
  };

  fireEvent.change(
    screen.getByLabelText("Omnyo profile package or Markdown role"),
    { target: { files: [file] } },
  );
}

it("retains the conflicting update across Escape and cancels without a write", async () => {
  const { saves } = await setup();
  choose("Workspace profile", "p1");
  upload();
  await screen.findByText(/Selected version/);
  fireEvent.click(button("Review profile"));

  const heading = await screen.findByRole("heading", {
    name: "Review disabled draft",
  });

  expect(document.activeElement).toBe(heading);
  expect(button("Save disabled update")).toHaveProperty("disabled", true);
  expect(screen.getByText("Local edit")).toBeTruthy();
  expect(screen.getByText("Group reports by symptom.")).toBeTruthy();
  choose("Choose role", "incoming");
  await waitFor(() =>
    expect(button("Save disabled update").matches(":disabled")).toBe(false),
  );
  fireEvent.keyDown(heading, { key: "Escape" });
  expect(document.activeElement).toBe(button("Resume profile review"));
  fireEvent.click(button("Resume profile review"));
  expect(screen.getByLabelText("Choose role")).toHaveProperty(
    "value",
    "incoming",
  );
  fireEvent.click(button("Keep existing"));
  expect(screen.getByRole("status").textContent).toContain("cancelled");
  expect(document.activeElement).toBe(button("Import or export a profile"));
  expect(saves).not.toHaveBeenCalled();
});

it.each([false, true])(
  "resolves a handle collision as a disabled copy, lost response %s",
  async (lost) => {
    const { saves } = await setup(lost);
    upload();
    await screen.findByText(/Selected version/);
    choose("Profile name", "Reports");
    choose("Handle without @", "luna");
    fireEvent.click(button("Review profile"));
    expect(document.activeElement).toBe(
      screen.getByLabelText("Handle without @"),
    );
    button("Review profile").focus();
    fireEvent.click(button("Review profile"));
    expect(document.activeElement).toBe(
      screen.getByLabelText("Handle without @"),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    choose("Handle without @", "reports");
    fireEvent.click(button("Review profile"));
    await screen.findByRole("heading", { name: "Two profiles share a handle" });
    expect(button("Save disabled draft")).toHaveProperty("disabled", true);
    fireEvent.click(button("Save as a new profile"));
    choose("Handle without @", "reports-web");
    fireEvent.click(button("Review profile"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Save disabled draft" }),
    );

    if (lost) {
      fireEvent.click(
        await screen.findByRole("button", { name: "Check saved revision" }),
      );
    }

    await screen.findByRole("heading", {
      name: lost
        ? "@reports-web · Saved revision"
        : "@reports-web saved · Disabled",
    });
    expect(saves).toHaveBeenCalledTimes(1);
    expect(saves).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "profile",
        target: { kind: "copy", name: "Reports", handle: "reports-web" },
      }),
    );
  },
);

it("never displays or sends detected private input", async () => {
  const { api } = await setup();
  upload("password = private-marker");
  await screen.findByText(/Remove private data/);
  expect(document.body.textContent).not.toContain("private-marker");
  expect(api.rpcCalls.map((call) => call.method)).toEqual([
    "workflow_profile_options",
  ]);
});

it("rereads only the selected Orca role and rejects a change after review", async () => {
  let text = "First role";
  const readOrcaRole = vi.fn(async () => ({ selectionId: "id", text }));
  vi.stubGlobal("omnyoDesktop", { readOrcaRole });
  const { saves } = await setup();
  fireEvent.click(button("Choose Orca folder"));
  await screen.findByText(/Selected version/);
  choose("Profile name", "Reports");
  choose("Handle without @", "reports-web");
  fireEvent.click(button("Review profile"));
  await screen.findByText("First role");
  text = "Changed";
  fireEvent.click(button("Save disabled draft"));
  await screen.findByText("Source changed or unavailable. Choose it again.");
  expect(readOrcaRole).toHaveBeenLastCalledWith("id");
  expect(saves).not.toHaveBeenCalled();
});
