import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  acquireProjectAttachmentOwnership,
  projectAttachmentThreads,
} from "@omnyo/db";
import { eq } from "drizzle-orm";
import { storeAttachment } from "../../src/services/projects/attachments.js";
import {
  issueImageTicket,
  submittedImageResolver,
} from "../../src/services/projects/submitted-images.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("internal project attachment content", () => {
  it("restricts short-lived image references to the submitted attachment, actor, thread and current host", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-image",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const { db } = harness.deps;
      const content = Buffer.alloc(70000, 2);
      const length = content.toString("base64").length;

      const image = await storeAttachment(
        db,
        harness.config.dataDir,
        project.id,
        new File([content], "shot.png", { type: "image/png" }),
      );

      const issue = () =>
        issueImageTicket(db, host.id, thread.id, project.id, image.path);

      expect(issue()).toBeUndefined();
      db.transaction((tx) =>
        acquireProjectAttachmentOwnership(tx, thread.id, [image.path]),
      );

      const route = vi
        .spyOn(harness.pluginService, "getHttpRoute")
        .mockReturnValueOnce({
          outcome: "found",
        } as ReturnType<typeof harness.pluginService.getHttpRoute>);

      const response = await harness.app.request(
        `/internal/session/project-attachment-content?sessionId=${session.id}&threadId=${thread.id}&projectId=${project.id}&path=${encodeURIComponent(image.path)}`,
        { headers: internalAuthHeaders(harness, { hostId: host.id }) },
      );

      expect(route).toHaveBeenCalledWith(
        "account-pool",
        "POST",
        "/v1/responses/history",
      );
      route.mockRestore();
      expect(response.status).toBe(200);
      expect(content.equals(Buffer.from(await response.arrayBuffer()))).toBe(
        true,
      );
      const ticket = response.headers.get("x-omnyo-image-ticket")!;
      expect(ticket).toMatch(/^[a-f0-9]{32}$/);
      const resolve = submittedImageResolver(db, harness.config.dataDir);

      const identity = {
        hostId: host.id,
        actorUserId: "local-owner",
        sessionId: thread.id,
      };

      for (const changed of [
        { actorUserId: "another" },
        { hostId: "other" },
        { sessionId: "other" },
      ]) {
        expect(
          await resolve({ ...identity, ...changed }, ticket, length),
        ).toBeNull();
      }

      expect(await resolve(identity, ticket, length + 4)).toBeNull();
      expect(content.equals((await resolve(identity, ticket, length))!)).toBe(
        true,
      );
      const now = Date.now();
      const time = vi.spyOn(Date, "now").mockReturnValue(now + 300001);

      try {
        expect(await resolve(identity, ticket, length)).toBeNull();
      } finally {
        time.mockRestore();
      }

      db.delete(projectAttachmentThreads)
        .where(eq(projectAttachmentThreads.threadId, thread.id))
        .run();
      expect(await resolve(identity, ticket, length)).toBeNull();
    });
  });

  it("returns attachment bytes to the daemon assigned to the thread environment", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-attachment-content",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const attachmentPath = "network-tab.har";
      await mkdir(join(harness.config.dataDir, "attachments", project.id), {
        recursive: true,
      });
      await writeFile(
        join(harness.config.dataDir, "attachments", project.id, attachmentPath),
        "har-content",
      );

      const response = await harness.app.request(
        `/internal/session/project-attachment-content?sessionId=${session.id}&threadId=${thread.id}&projectId=${project.id}&path=${attachmentPath}`,
        {
          headers: internalAuthHeaders(harness, { hostId: host.id }),
        },
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "application/octet-stream",
      );
      await expect(response.text()).resolves.toBe("har-content");
    });
  });

  it("rejects a daemon that is not assigned to the thread environment", async () => {
    await withTestHarness(async (harness) => {
      const hostA = seedHostSession(harness.deps, {
        id: "host-attachment-content-a",
      });

      const hostB = seedHostSession(harness.deps, {
        id: "host-attachment-content-b",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: hostA.host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: hostA.host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const response = await harness.app.request(
        `/internal/session/project-attachment-content?sessionId=${hostB.session.id}&threadId=${thread.id}&projectId=${project.id}&path=network-tab.har`,
        {
          headers: internalAuthHeaders(harness, { hostId: hostB.host.id }),
        },
      );

      expect(response.status).toBe(403);
    });
  });

  it("rejects a project-scoped attachment token request for a mismatched project id", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-attachment-content-project-mismatch",
      });

      const { project: threadProject } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: threadProject.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: threadProject.id,
        environmentId: environment.id,
      });

      const response = await harness.app.request(
        `/internal/session/project-attachment-content?sessionId=${session.id}&threadId=${thread.id}&projectId=proj_missing_attachment_content&path=network-tab.har`,
        {
          headers: internalAuthHeaders(harness, { hostId: host.id }),
        },
      );

      expect(response.status).toBe(403);
    });
  });
});
