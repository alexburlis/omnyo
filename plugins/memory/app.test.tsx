// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("./app"));

const memory = {
  id: "mem_1",
  scope: "project",
  projectId: "proj_1",
  name: "validation",
  summary: "Run focused tests.",
  details: "Use the repository test command.",
  kind: "procedure",
  tags: ["testing"],
  importance: 60,
  pinned: false,
  version: 1,
  updatedAt: 1_700_000_000_000,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("memory settings", () => {
  it("lists all memories and saves an inline edit", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          listMemories: () => ({ memories: [memory] }),
          updateMemory: () => ({
            memory: {
              ...memory,
              summary: "Run all focused tests.",
              version: 2,
            },
          }),
        },
      },
    );

    expect(await slot.findByText("validation")).toBeTruthy();
    expect(slot.getByText("Project")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Edit" }));
    fireEvent.change(slot.getByLabelText("Memory summary"), {
      target: { value: "Run all focused tests." },
    });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "updateMemory",
        input: expect.objectContaining({
          id: memory.id,
          expectedVersion: 1,
          summary: "Run all focused tests.",
        }),
      }),
    );
    await slot.findByText("Run all focused tests.");
  });

  it("confirms and deletes a memory", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          listMemories: () => ({ memories: [memory] }),
          deleteMemory: () => ({ deleted: { id: memory.id, version: 2 } }),
        },
      },
    );

    expect(await slot.findByText("validation")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Delete validation" }));
    expect(slot.rpcCalls).not.toContainEqual(
      expect.objectContaining({ method: "deleteMemory" }),
    );
    fireEvent.click(slot.getByRole("button", { name: "Delete memory" }));

    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "deleteMemory",
        input: { id: memory.id, expectedVersion: 1 },
      }),
    );
    await waitFor(() => expect(slot.queryByText("validation")).toBeNull());
  });

  it("updates memory optimistically and rolls back on failure", async () => {
    let rejectSave!: (error: Error) => void;

    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          listMemories: () => ({ memories: [memory] }),
          updateMemory: () =>
            new Promise((_, reject) => {
              rejectSave = reject;
            }),
        },
      },
    );

    expect(await slot.findByText("validation")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Edit" }));
    fireEvent.change(slot.getByLabelText("Memory summary"), {
      target: { value: "Optimistic summary" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));

    expect(slot.getByText("Optimistic summary")).toBeTruthy();
    expect(slot.queryByLabelText("Memory summary")).toBeNull();

    rejectSave(new Error("Version conflict"));

    await waitFor(() => {
      expect(slot.getByText("Run focused tests.")).toBeTruthy();
      expect(slot.getByText("Version conflict")).toBeTruthy();
    });
  });

  it("deletes memory optimistically and restores it on failure", async () => {
    let rejectDelete!: (error: Error) => void;

    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          listMemories: () => ({ memories: [memory] }),
          deleteMemory: () =>
            new Promise((_, reject) => {
              rejectDelete = reject;
            }),
        },
      },
    );

    expect(await slot.findByText("validation")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Delete validation" }));
    fireEvent.click(slot.getByRole("button", { name: "Delete memory" }));

    expect(slot.queryByText("validation")).toBeNull();

    rejectDelete(new Error("Delete failed"));

    await waitFor(() => {
      expect(slot.getByText("validation")).toBeTruthy();
      expect(slot.getByText("Delete failed")).toBeTruthy();
    });
  });
});
