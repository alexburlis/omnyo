import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { webBuildSchema, type WebUpdateIdentity } from "@omnyo/server-contract";
import { action } from "../action.js";
import { createCliOmnyoSdk } from "../client.js";
import { outputJson } from "./helpers.js";

const replaceActiveDescription =
  "Exact active generation id, or packaged; only to remove your own live change or for an explicitly instructed replacement";

function expectedActiveGeneration(
  active: WebUpdateIdentity | null,
  replaceActive: string | undefined,
  refusal: (active: WebUpdateIdentity) => string,
) {
  if (replaceActive === undefined) {
    if (active !== null) throw new Error(refusal(active));

    return null;
  }

  if (replaceActive === "packaged") return null;

  if (!/^[a-f0-9]{64}$/u.test(replaceActive))
    throw new Error(
      "--replace-active takes the exact active generation id from `omnyo updates web status --json`, or packaged.",
    );

  return replaceActive;
}

export function registerWebUpdateCommands(
  updates: Command,
  getUrl: () => string,
) {
  const web = updates
    .command("web")
    .description(
      "Publish the compatible server-hosted interface without restarting Omnyo",
    );

  web
    .command("status", { isDefault: true })
    .option("--json", "Print JSON")
    .action(
      action(async (options: { json?: boolean }) => {
        const status =
          await createCliOmnyoSdk(getUrl()).system.webUpdateStatus();

        if (!outputJson(options, status))
          console.log(
            status.supported
              ? `Web updates available. Active: ${status.active?.sourceCommit ?? "packaged interface"}`
              : "A full Omnyo release is needed to enable web updates.",
          );
      }),
    );
  web
    .command("apply")
    .requiredOption("--directory <path>", "Verified app build directory")
    .option("--replace-active <generation>", replaceActiveDescription)
    .option("--json", "Print JSON")
    .action(
      action(
        async (options: {
          directory: string;
          json?: boolean;
          replaceActive?: string;
        }) => {
          const directory = resolve(options.directory);

          const build = webBuildSchema.parse(
            JSON.parse(
              await readFile(join(directory, "web-build.json"), "utf8"),
            ),
          );

          const id = createHash("sha256")
            .update(JSON.stringify(build))
            .digest("hex");

          const system = createCliOmnyoSdk(getUrl()).system;
          const status = await system.webUpdateStatus();

          if (status.active?.id === id) {
            if (!outputJson(options, status))
              console.log("This web build is already active.");

            return;
          }

          if (
            !status.supported ||
            status.compatibilityHash !== build.compatibilityHash
          )
            throw new Error("This change requires a full Omnyo release.");

          const expectedActive = expectedActiveGeneration(
            status.active,
            options.replaceActive,
            (active) =>
              `Web generation ${active.id} (source ${active.sourceCommit}) is active, and this command cannot check that the build contains it. Publish with pnpm private:web, or pass --replace-active ${active.id} only to remove your own live change or when you were explicitly told to replace it.`,
          );

          const beginResult = await system.webUpdateBegin({
            build,
            expectedActive,
          });

          const { uploadId } = beginResult;

          const missingSet =
            beginResult.missingPaths === undefined
              ? null
              : new Set(beginResult.missingPaths);

          const filesToUpload =
            missingSet === null
              ? build.files
              : build.files.filter((file) => missingSet.has(file.path));

          const reusedCount = build.files.length - filesToUpload.length;

          console.error(
            `Web upload ${uploadId}: ${build.sourceCommit}, ${build.files.length} verified files (${filesToUpload.length} to upload, ${reusedCount} reused).`,
          );

          try {
            const readVerifiedFile = async (
              file: (typeof build.files)[number],
            ) => {
              const path = join(directory, file.path);
              const entry = await lstat(path);

              if (!entry.isFile() || entry.isSymbolicLink())
                throw new Error("Web builds require regular files.");
              const bytes = await readFile(path);

              if (
                bytes.length !== file.size ||
                createHash("sha256").update(bytes).digest("hex") !== file.sha256
              )
                throw new Error("Web build bytes changed after verification.");

              return {
                path: file.path,
                content: bytes.toString("base64"),
                rawSize: bytes.length,
              };
            };

            const MAX_BATCH_FILES = 64;
            const MAX_BATCH_RAW_BYTES = 12 * 1024 * 1024;
            const UPLOAD_CONCURRENCY = 4;

            const runPool = async <T>(
              items: readonly T[],
              limit: number,
              worker: (item: T) => Promise<void>,
            ) => {
              if (items.length === 0) return;

              let nextIndex = 0;
              let hasError = false;
              let firstError: unknown;
              const workerCount = Math.min(limit, items.length);

              await Promise.allSettled(
                Array.from({ length: workerCount }, async () => {
                  while (!hasError) {
                    const index = nextIndex;
                    nextIndex += 1;

                    if (index >= items.length) return;
                    const item = items[index];

                    if (item === undefined) continue;

                    try {
                      await worker(item);
                    } catch (error) {
                      if (!hasError) {
                        hasError = true;
                        firstError = error;
                      }
                    }
                  }
                }),
              );

              if (hasError) throw firstError;
            };

            const uploadSingleFiles = async (
              files: (typeof filesToUpload)[number][],
            ) => {
              await runPool(files, UPLOAD_CONCURRENCY, async (file) => {
                const verified = await readVerifiedFile(file);

                await system.webUpdateUpload({
                  uploadId,
                  path: verified.path,
                  content: verified.content,
                });
              });
            };

            const uploadBatch = async (
              batch: (typeof filesToUpload)[number][],
            ) => {
              const verifiedFiles = await Promise.all(
                batch.map(readVerifiedFile),
              );

              await system.webUpdateUploadBatch({
                uploadId,
                files: verifiedFiles.map(({ path, content }) => ({
                  path,
                  content,
                })),
              });
            };

            const supportsBatchEndpoint = Array.isArray(
              beginResult.missingPaths,
            );

            if (!supportsBatchEndpoint) {
              await uploadSingleFiles(filesToUpload);
            } else {
              const batches: Array<(typeof filesToUpload)[number][]> = [];
              let currentBatch: (typeof filesToUpload)[number][] = [];
              let currentBatchBytes = 0;

              for (const file of filesToUpload) {
                if (
                  currentBatch.length > 0 &&
                  (currentBatch.length >= MAX_BATCH_FILES ||
                    currentBatchBytes + file.size > MAX_BATCH_RAW_BYTES)
                ) {
                  batches.push(currentBatch);
                  currentBatch = [];
                  currentBatchBytes = 0;
                }

                currentBatch.push(file);
                currentBatchBytes += file.size;
              }

              if (currentBatch.length > 0) {
                batches.push(currentBatch);
              }

              if (batches.length > 0) {
                let batch0Supported = true;

                try {
                  await uploadBatch(batches[0]!);
                } catch (err) {
                  const statusCode =
                    typeof err === "object" && err !== null && "status" in err
                      ? Number(err.status)
                      : 0;

                  if (statusCode === 404 || statusCode === 405) {
                    batch0Supported = false;
                  } else {
                    throw err;
                  }
                }

                if (!batch0Supported) {
                  await uploadSingleFiles(filesToUpload);
                } else if (batches.length > 1) {
                  await runPool(
                    batches.slice(1),
                    UPLOAD_CONCURRENCY,
                    uploadBatch,
                  );
                }
              }
            }

            const result = await system.webUpdateApply({
              uploadId,
              expectedActive,
            });

            if (!outputJson(options, result))
              console.log(
                "Web interface published. Reload the page when ready; running chats continue.",
              );
          } finally {
            await system.webUpdateAbort({ uploadId }).catch(() => undefined);
          }
        },
      ),
    );
  web
    .command("rollback")
    .option("--replace-active <generation>", replaceActiveDescription)
    .option("--json", "Print JSON")
    .action(
      action(async (options: { json?: boolean; replaceActive?: string }) => {
        const system = createCliOmnyoSdk(getUrl()).system;
        const status = await system.webUpdateStatus();

        const result = await system.webUpdateRollback({
          expectedActive: expectedActiveGeneration(
            status.active,
            options.replaceActive,
            (active) =>
              `Rollback removes active web generation ${active.id} (source ${active.sourceCommit}). Roll back only a generation you activated or were told to remove, and name it with --replace-active ${active.id}.`,
          ),
        });

        if (!outputJson(options, result))
          console.log(
            "Previous web interface restored. Reload the page when ready.",
          );
      }),
    );
}
