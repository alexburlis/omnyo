import { managedDownloadSource } from "@omnyo/process-utils/file-transfer";
import { fetchLanFile } from "@omnyo/process-utils/lan-route";
import { stageManagedFile } from "../managed-files.js";
import {
  CommandDispatchError,
  type CommandDispatchOptions,
  type CommandOf,
} from "../command-dispatch-support.js";

export async function stageManagedFileCommand(
  command: CommandOf<"host.stage_managed_file">,
  options: CommandDispatchOptions,
) {
  if (options.sharedRun)
    throw new CommandDispatchError(
      "attachment_unavailable",
      "Private attachment unavailable to this run",
    );
  const signal = AbortSignal.timeout(30 * 60 * 1000);

  const openSource = managedDownloadSource(
    (route, init) => {
      const headers = new Headers(init.headers);
      headers.set("x-omnyo-file-grant", command.grant);

      return fetchLanFile(command.endpoint, route, { ...init, headers });
    },
    command.id,
    signal,
  );

  try {
    const path = await stageManagedFile({
      threadStorageRootPath: options.threadStorageRootPath,
      threadId: command.threadId,
      id: command.id,
      name: command.name,
      sizeBytes: command.sizeBytes,
      sha256: command.sha256,
      openSource,
      signal,
    });

    return { path };
  } catch {
    // SAFETY: Do not surface the signed grant, endpoint or local paths through RPC diagnostics.
    throw new CommandDispatchError(
      "attachment_unavailable",
      "Could not verify this attachment. Check LAN connectivity, file access and disk space, then retry.",
    );
  }
}
