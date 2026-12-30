import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { it, expect, vi } from "vitest";
import { uploadDesktopSelection } from "../src/managed-upload.js";

it("keeps local paths private and waits for verified staging even on a resumed upload", async () => {
  const root = await mkdtemp(join(tmpdir(), "managed-upload-"));

  try {
    const path = join(root, "file.txt");
    await writeFile(path, "five!");

    const input = {
      path,
      id: randomUUID(),
      threadId: "thr_test",
      hostId: "host_test",
      projectId: "project",
    };

    const result = {
      path: ".managed-v1/test",
      type: "localFile",
      name: "file.txt",
      sizeBytes: 5,
      sourceProjectId: "project",
    };

    const request = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json(result),
    );

    request.mockResolvedValueOnce(
      Response.json({ ready: true, path: result.path }),
    );
    const current = vi.fn();

    const args = {
      signal: new AbortController().signal,
      progress: vi.fn(),
      current,
      origin: "https://omnyo.test/thread",
      request,
    };

    await expect(uploadDesktopSelection(input, args)).resolves.toEqual(result);
    expect(current).toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);

    for (const [url, init] of request.mock.calls) {
      expect(url).toBe(
        "https://omnyo.test/api/v1/projects/project/managed-attachments",
      );
      expect(init.redirect).toBe("error");
      expect(String(init.body)).not.toContain(root);
      expect(String(init.body)).not.toContain("five!");
    }

    expect(String(request.mock.calls[1]?.[1].body)).toContain(
      '"action":"stage"',
    );
    current.mockImplementationOnce(() => {
      throw new Error("changed");
    });
    await expect(uploadDesktopSelection(input, args)).rejects.toThrow(
      "changed",
    );
    expect(request).toHaveBeenCalledTimes(2);
    request
      .mockResolvedValueOnce(Response.json({ ready: true, path: result.path }))
      .mockRejectedValueOnce(new Error("lost acknowledgement"))
      .mockResolvedValueOnce(Response.json({ ready: true, path: result.path }));
    await expect(uploadDesktopSelection(input, args)).rejects.toThrow(
      "lost acknowledgement",
    );
    await expect(
      uploadDesktopSelection({ ...input, id: randomUUID() }, args),
    ).resolves.toEqual(result);
    expect(String(request.mock.calls[4]?.[1].body)).toContain(
      '"resume":".managed-v1/test"',
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
