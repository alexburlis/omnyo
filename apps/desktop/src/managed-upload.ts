import { createHash } from "node:crypto";
import { basename } from "node:path";
import {
  describeManagedFile,
  uploadManagedFile,
} from "@omnyo/process-utils/file-transfer";
import { connectLan, requestLanFile } from "@omnyo/process-utils/lan-route";
import { z } from "zod";

const session = z.object({
  version: z.literal(1),
  origins: z.array(z.string()).max(8),
  certificate: z.string(),
  challenge: z.string(),
  receipt: z.string(),
  expiresAt: z.number(),
});

const beginResult = z.discriminatedUnion("ready", [
  z.object({ ready: z.literal(true), path: z.string() }),
  z.object({
    ready: z.literal(false),
    path: z.string(),
    id: z.string(),
    grant: z.string(),
    endpoint: session,
  }),
]);

const dest = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);

export const selection = z
  .object({
    id: z.string().uuid(),
    projectId: dest,
    displayName: z.string().min(1).max(255).optional(),
    threadId: dest,
    hostId: dest,
    path: z.string().min(1).max(8192),
  })
  .strict();

interface UploadControl {
  request: (url: string, init: RequestInit) => Promise<Response>;
  origin: string;
  current: () => void;
  signal: AbortSignal;
  progress: (message: string) => void;
}

const unfinished = new Map<string, string>();

export async function uploadDesktopSelection(
  input: z.infer<typeof selection>,
  args: UploadControl,
) {
  const { threadId, hostId, projectId, path } = input;
  const { signal, progress } = args;

  const url = new URL(
    "/api/v1/projects/" +
      encodeURIComponent(projectId) +
      "/managed-attachments",
    args.origin,
  );

  const control = async (fields: Record<string, string | number>) => {
    args.current();
    signal.throwIfAborted();

    const response = await args.request(url.href, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId, hostId, ...fields }),
    });

    args.current();

    if (!response.ok)
      throw new Error(
        response.status === 403
          ? "Only the chat owner can attach this file."
          : "Check the selected machine, disk space and LAN connection. Retry the attachment.",
      );

    return response.json();
  };

  progress("Verifying file…");
  const description = await describeManagedFile(path, signal);
  const { sizeBytes, sha256 } = description;

  const name = input.displayName ?? basename(path);

  const scope = createHash("sha256")
    .update(
      JSON.stringify([
        url.href,
        threadId,
        hostId,
        path,
        name,
        sizeBytes,
        sha256,
      ]),
    )
    .digest("hex");

  const resume = unfinished.get(scope);
  unfinished.delete(scope);

  const upload = beginResult.parse(
    await control({
      action: "begin",
      name,
      ...(resume ? { resume } : {}),
      sizeBytes,
      sha256,
    }),
  );

  if (unfinished.size >= 128) {
    const first = unfinished.keys().next();

    if (!first.done) unfinished.delete(first.value);
  }

  unfinished.set(scope, upload.path);

  if (!upload.ready) {
    progress("Connecting over LAN…");
    const connection = await connectLan(upload.endpoint);
    const route = "/internal/managed-files/" + upload.id;
    const grant = { "x-omnyo-file-grant": upload.grant };
    let last = -1;

    try {
      await uploadManagedFile({
        ...description,
        path,
        id: upload.id,
        signal,
        fetch: (key, init) => {
          args.current();

          if (key !== route) throw new Error("Attachment target changed.");
          const headers = new Headers(init.headers);
          headers.set("x-omnyo-file-grant", upload.grant);

          return requestLanFile(connection, key, { ...init, headers });
        },
        onProgress: (sent) => {
          const percent = Math.floor((sent / sizeBytes) * 100);

          if (percent !== last) {
            args.current();
            last = percent;
            progress("LAN · " + percent + "%");
          }
        },
      });
    } catch (error) {
      if (signal.aborted)
        await requestLanFile(connection, route, {
          method: "DELETE",
          headers: grant,
          signal: AbortSignal.timeout(2000),
        }).catch(() => undefined);
      throw error;
    } finally {
      connection.agent.destroy();
    }
  }

  progress("Preparing on destination…");
  const result = await control({ action: "stage", path: upload.path });

  const staged = z
    .object({
      type: z.literal("localFile"),
      path: z.literal(upload.path),
      sourceProjectId: z.literal(projectId),
      sizeBytes: z.literal(sizeBytes),
      name: z.string(),
    })
    .parse(result);

  if (unfinished.get(scope) === upload.path) unfinished.delete(scope);

  return staged;
}
