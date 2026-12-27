import {
  mkdir,
  mkdtemp,
  writeFile,
  chmod,
  symlink,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseWorkflowImportLink,
  readWorkflowImportFile,
  readOrcaRole,
  StateMachineTemplateSelection,
  WorkflowImportQueue,
  workflowImportDestination,
} from "../src/workflow-import.js";

describe("native workflow intake", () => {
  const shareId = "a".repeat(32);
  it("accepts only a bounded opaque share reference", () => {
    expect(
      parseWorkflowImportLink(`omnyo://workflows/import/${shareId}`),
    ).toEqual({ kind: "share", shareId });

    for (const value of [
      `omnyo://workflows/import/${shareId}?server=attacker`,
      "omnyo://workflows/import/../../secret",
      "https://attacker.invalid/w/x",
      `omnyo://workflows/import/${"a".repeat(129)}`,
    ])
      expect(parseWorkflowImportLink(value)).toBeNull();
  });
  it("queues cold and warm imports for one consumption", () => {
    const queue = new WorkflowImportQueue();
    expect(queue.take()).toBeNull();
    queue.add({ kind: "share", shareId });
    queue.add({ kind: "file", filename: "draft.omnyoworkflow", text: "{}" });
    expect(queue.pending).toBe(true);
    expect(queue.take()).toEqual({ kind: "share", shareId });
    expect(queue.take()).toEqual({
      kind: "file",
      filename: "draft.omnyoworkflow",
      text: "{}",
    });
    expect(queue.pending).toBe(false);
    expect(queue.take()).toBeNull();

    for (let i = 0; i < 8; i++) queue.add({ kind: "share", shareId });
    expect(() => queue.add({ kind: "share", shareId })).toThrow();
  });
  it("retains the selected coordinator mount and never accepts a link destination", () => {
    expect(
      workflowImportDestination("https://coordinator.example/mount/"),
    ).toBe(
      "https://coordinator.example/mount/plugins/automations/automations/import",
    );
    expect(() => workflowImportDestination("file:///tmp/evil")).toThrow();
    expect(() =>
      workflowImportDestination("https://user:password@example.test"),
    ).toThrow();
  });
  it("reads only bounded UTF8 regular files and strips the native path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "omnyo-workflow-test-"));

    try {
      const file = join(directory, "input.omnyoworkflow");
      await writeFile(file, '{"title":"fictional"}');
      expect(await readWorkflowImportFile(file)).toEqual({
        kind: "file",
        filename: "input.omnyoworkflow",
        text: '{"title":"fictional"}',
      });
      const linked = join(directory, "linked.omnyoworkflow");
      await symlink(file, linked);
      await expect(readWorkflowImportFile(linked)).rejects.toThrow();
      await chmod(file, 0o755);
      await expect(readWorkflowImportFile(file)).rejects.toThrow("plain data");
      await chmod(file, 0o644);
      await writeFile(file, new Uint8Array(256 * 1024 + 1));
      await expect(readWorkflowImportFile(file)).rejects.toThrow();
      await writeFile(file, new Uint8Array([0xff]));
      await expect(readWorkflowImportFile(file)).rejects.toThrow();
      await expect(
        readWorkflowImportFile("relative.omnyoworkflow"),
      ).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});

it("opens only the selected root's SOUL.md, without following links", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omnyo-profile-test-"));

  try {
    const root = join(directory, "chosen");
    await mkdir(root);
    const role = join(root, "SOUL.md");
    const privateFile = join(directory, "private.md");
    await writeFile(privateFile, "excluded");
    await writeFile(join(root, ".settings"), "excluded");
    await expect(readOrcaRole(root)).rejects.toThrow();
    await symlink(privateFile, role);
    await expect(readOrcaRole(root)).rejects.toThrow();
    await rm(role);
    await writeFile(role, "Exact role.\r\n");
    expect(await readOrcaRole(root)).toBe("Exact role.\r\n");
    await writeFile(role, "Changed.");
    expect(await readOrcaRole(root)).toBe("Changed.");
    await writeFile(role, new Uint8Array([0xff]));
    await expect(readOrcaRole(root)).rejects.toThrow();
    await writeFile(role, new Uint8Array(256 * 1024 + 1));
    await expect(readOrcaRole(root)).rejects.toThrow();
    await expect(readOrcaRole("relative")).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true });
  }
});

describe("state machine template review", () => {
  const link = "omnyo://state-machines/new/sentry-auto-solve";
  const server = "https://coordinator.example/mount/?view=recent#old";

  it("only accepts the exact built-in template link", async () => {
    const selection = new StateMachineTemplateSelection();

    for (const candidate of [
      "omnyo://state-machines/new/unknown",
      "omnyo://state-machines/run/sentry-auto-solve",
      "omnyo://skills/import/sentry-auto-solve",
      "omnyo://workflows/import/" + "a".repeat(32),
      link + "?start=true",
      link + "#open",
      link + "/extra",
      link + "\n",
    ]) {
      expect(selection.accept(candidate)).toBe(false);
    }

    expect(
      await selection.open(server, async () => {
        throw new Error("Unexpected route");
      }),
    ).toBe(false);
  });

  it("retains a failed selection until a connected coordinator opens the review panel once", async () => {
    const selection = new StateMachineTemplateSelection();
    const urls: string[] = [];

    const load = async (url: string) => {
      urls.push(url);
    };

    expect(selection.accept(link)).toBe(true);
    await expect(selection.open("file:///tmp", load)).rejects.toThrow(
      "connected coordinator",
    );
    await expect(
      selection.open("https://user@coordinator.example", load),
    ).rejects.toThrow("connected coordinator");
    await expect(
      selection.open(server, async () => {
        throw new Error("Offline");
      }),
    ).rejects.toThrow("Offline");
    expect(await selection.open(server, load)).toBe(true);
    expect(await selection.open(server, load)).toBe(false);
    expect(urls).toEqual([
      "https://coordinator.example/mount/plugins/state-machines/machines/new/sentry-auto-solve",
    ]);
  });
});
