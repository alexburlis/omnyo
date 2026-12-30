import { randomUUID } from "node:crypto";
import {
  getProjectAttachment,
  recordProjectAttachment,
  projectAttachments,
} from "@omnyo/db";
import { managedFileKey, parseManagedFileKey } from "@omnyo/domain";
import { and, eq, isNull, like } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import { browserRequestProblem } from "../browser-request-guard.js";
import { getRequestCallerSurface } from "../caller-surface.js";
import { getRequestAuthSource, requireOwnerRole } from "../request-context.js";
import { ApiError } from "../errors.js";
import { requirePublicProject } from "../services/lib/entity-lookup.js";
import { offerLanEndpoint } from "../services/machines/lan-listener.js";
import {
  assertManagedTarget,
  issueManagedGrant,
  stageOnMachine,
} from "../services/projects/managed-files.js";
import type { AppDeps } from "../types.js";

const target = z.object({
  threadId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/u),
  hostId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/u),
});

const requestSchema = z.discriminatedUnion("action", [
  target
    .extend({
      action: z.literal("begin"),
      name: z
        .string()
        .min(1)
        .max(255)
        .regex(/^[^/\\\u0000-\u001f]+$/u),
      sha256: z.string().regex(/^[a-f0-9]{64}$/u),
      sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      resume: z.string().max(512).optional(),
    })
    .strict(),
  target
    .extend({ action: z.literal("stage"), path: z.string().max(512) })
    .strict(),
]);

export function registerManagedAttachmentRoutes(app: Hono, deps: AppDeps) {
  app.post("/projects/:id/managed-attachments", async (context) => {
    const ownerUserId = requireOwnerRole(
      context,
      "attach a desktop file",
    ).userId;

    const source = getRequestAuthSource(context);

    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (
      problem ||
      getRequestCallerSurface(context) !== "app" ||
      (source !== "local-owner" && source !== "gate-session")
    )
      throw new ApiError(
        403,
        "forbidden",
        "Only the signed-in owner can attach desktop files.",
      );

    const parsed = requestSchema.safeParse(
      await context.req.json().catch(() => null),
    );

    if (!parsed.success)
      throw new ApiError(400, "invalid_request", "Invalid file selection.");
    const input = parsed.data;
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId, ownerUserId);
    const { threadId, hostId } = input;
    assertManagedTarget(deps, threadId, projectId, hostId, ownerUserId, true);
    context.header("cache-control", "no-store");

    if (input.action === "stage") {
      const file = getProjectAttachment(deps.db, projectId, input.path);
      const ref = parseManagedFileKey(input.path);

      if (
        !file ||
        file.ownerUserId !== ownerUserId ||
        !ref ||
        ref.threadId !== threadId ||
        ref.hostId !== hostId
      )
        throw new ApiError(404, "not_found", "File unavailable.");
      await stageOnMachine(deps, file, hostId, context.req.raw.signal);
      assertManagedTarget(deps, threadId, projectId, hostId, ownerUserId, true);

      return context.json({
        type: "localFile",
        name: file.originalName,
        path: file.storedPath,
        sourceProjectId: projectId,
        sizeBytes: file.sizeBytes,
      });
    }

    const endpoint = await offerLanEndpoint(deps, source === "local-owner");

    if (!endpoint)
      throw new ApiError(
        409,
        "placement_refused",
        "Waiting for LAN. Reconnect and retry.",
      );
    const { name, sha256, sizeBytes } = input;

    const resume = input.resume
      ? getProjectAttachment(deps.db, projectId, input.resume)
      : deps.db
          .select()
          .from(projectAttachments)
          .where(
            and(
              eq(projectAttachments.projectId, projectId),
              eq(projectAttachments.ownerUserId, ownerUserId),
              eq(projectAttachments.originalName, name),
              eq(projectAttachments.sizeBytes, sizeBytes),
              isNull(projectAttachments.readyAt),
              isNull(projectAttachments.deletionClaimedAt),
              like(
                projectAttachments.storedPath,
                ".managed-v1/%/" + sha256 + "/" + sizeBytes,
              ),
            ),
          )
          .all()
          .find((row) => {
            const prior = parseManagedFileKey(row.storedPath);

            return prior?.threadId === threadId && prior.hostId === hostId;
          });

    const id =
      (resume && parseManagedFileKey(resume.storedPath)?.id) || randomUUID();

    const storedPath = managedFileKey({
      threadId,
      hostId,
      id,
      sha256,
      sizeBytes,
    });

    if (
      resume &&
      (resume.storedPath !== storedPath ||
        resume.ownerUserId !== ownerUserId ||
        resume.originalName !== name ||
        resume.deletionClaimedAt !== null)
    )
      throw new ApiError(
        409,
        "placement_refused",
        "The selection changed. Attach it again.",
      );

    const file =
      resume ??
      recordProjectAttachment(deps.db, {
        ownerUserId,
        projectId,
        storedPath,
        originalName: name,
        mimeType: null,
        sizeBytes,
        createdAt: Date.now(),
        readyAt: null,
      });

    if (file.readyAt !== null)
      return context.json({ ready: true, path: storedPath });
    const { token } = issueManagedGrant(deps, file, hostId, "upload");

    return context.json({
      ready: false,
      path: storedPath,
      id,
      grant: token,
      endpoint,
    });
  });
}
