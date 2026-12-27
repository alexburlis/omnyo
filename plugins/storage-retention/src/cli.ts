import { output } from "./cli-output.js";
import type { Storage } from "./storage.js";
import { z } from "zod";
import {
  PLUGIN_CLI_OUTPUT_MAX_BYTES,
  cliCommand,
  defineCli,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { policySchema } from "./contract.js";
import type { Service } from "./service.js";
import type { ManagedService } from "./managed-service.js";
import { managedCliCommands } from "./managed-cli.js";
import { housekeepingCliCommands } from "./housekeeping-cli.js";
import type { HousekeepingService } from "./housekeeping-service.js";

import type { Worktrees } from "./worktrees/server.js";

const MACHINE = { type: "string", description: "Machine ID" } as const;

const YES = {
  type: "boolean",
  description: "Confirm this destructive operation",
} as const;

function required(value: string | undefined, name: string) {
  if (!value) throw new Error(`Provide --${name}.`);

  return value;
}

function booleanSetting(
  value: string | undefined,
  fallback: boolean,
  flag: string,
) {
  if (value === undefined) return fallback;

  if (value !== "true" && value !== "false")
    throw new Error(`Use true or false for --${flag}.`);

  return value === "true";
}

function days(value: string | undefined, fallback: number | null) {
  if (value === undefined) return fallback;

  if (value === "never") return null;

  if (!/^\d+$/.test(value))
    throw new Error("Use a number of days (1–3650) or never.");

  return Number(value);
}

export function registerCli(
  api: PluginApi,
  service: Service,
  storage: Storage,
  managed: ManagedService,
  housekeeping: HousekeepingService,
  worktrees: Worktrees,
) {
  api.cli.register(
    defineCli({
      name: "storage",
      summary: "Inspect storage and manage thread retention (JSON output)",
      root: cliCommand({
        summary: "Show storage commands",
        run: (input) => ({ exitCode: 0, stdout: input.help }),
      }),
      commands: {
        ...managedCliCommands(managed),
        ...housekeepingCliCommands(housekeeping),
        worktrees: cliCommand({
          summary: "Read the saved worktree and branch inventory",
          aliases: ["worktrees status"],
          positionals: [{ name: "project", description: "Project ID" }],
          options: {
            summary: {
              type: "boolean",
              description: "Return totals and scan metadata only",
            },
            limit: {
              type: "string",
              description: "Maximum entries/items to return per page",
            },
            offset: {
              type: "string",
              description: "Starting offset for paginated entries/items",
            },
          },
          run: (input) =>
            output(async () => {
              const current = worktrees.status(input.positionals.project);
              const snapshot = current.snapshot;

              if (!snapshot) return current;

              const summaryOnly = input.options.summary === true;
              const offsetRaw = input.options.offset;
              const limitRaw = input.options.limit;

              if (offsetRaw !== undefined && !/^\d+$/u.test(offsetRaw))
                throw new Error("Use a non-negative integer for --offset.");

              if (
                limitRaw !== undefined &&
                (!/^\d+$/u.test(limitRaw) || Number(limitRaw) < 1)
              )
                throw new Error("Use a positive integer for --limit.");

              const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);

              const requestedLimit =
                limitRaw === undefined ? null : Number(limitRaw);

              const paginate = (limit: number | null, isSummary: boolean) => {
                const entries = isSummary
                  ? []
                  : limit === null
                    ? snapshot.entries.slice(offset)
                    : snapshot.entries.slice(offset, offset + limit);

                const items = isSummary
                  ? []
                  : limit === null
                    ? snapshot.items.slice(offset)
                    : snapshot.items.slice(offset, offset + limit);

                const nextEntriesOffset = offset + entries.length;
                const nextItemsOffset = offset + items.length;

                const truncated =
                  entries.length <
                    Math.max(0, snapshot.entries.length - offset) ||
                  items.length < Math.max(0, snapshot.items.length - offset) ||
                  (offset > 0 &&
                    (snapshot.entries.length > 0 || snapshot.items.length > 0));

                return {
                  ...current,
                  pagination: {
                    totalEntries: snapshot.entries.length,
                    totalItems: snapshot.items.length,
                    returnedEntries: entries.length,
                    returnedItems: items.length,
                    offset,
                    truncated,
                    nextOffset:
                      nextEntriesOffset < snapshot.entries.length ||
                      nextItemsOffset < snapshot.items.length
                        ? Math.min(
                            nextEntriesOffset < snapshot.entries.length
                              ? nextEntriesOffset
                              : Number.POSITIVE_INFINITY,
                            nextItemsOffset < snapshot.items.length
                              ? nextItemsOffset
                              : Number.POSITIVE_INFINITY,
                          )
                        : null,
                  },
                  snapshot: {
                    ...snapshot,
                    entries,
                    items,
                  },
                };
              };

              if (summaryOnly || requestedLimit !== null) {
                const result = paginate(requestedLimit ?? 0, summaryOnly);

                if (
                  Buffer.byteLength(JSON.stringify(result) + "\n") <=
                  PLUGIN_CLI_OUTPUT_MAX_BYTES
                )
                  return result;
              } else {
                if (
                  Buffer.byteLength(JSON.stringify(current) + "\n") <=
                  PLUGIN_CLI_OUTPUT_MAX_BYTES
                )
                  return current;
              }

              let candidate = Math.min(
                requestedLimit ??
                  Math.max(snapshot.entries.length, snapshot.items.length),
                200,
              );

              while (candidate > 0) {
                const page = paginate(candidate, false);

                if (
                  Buffer.byteLength(JSON.stringify(page) + "\n") <=
                  PLUGIN_CLI_OUTPUT_MAX_BYTES
                )
                  return page;
                candidate = Math.floor(candidate / 2);
              }

              return paginate(0, true);
            }),
        }),
        "worktrees rescan": cliCommand({
          summary: "Start a fresh worktree and branch scan",
          run: () => output(async () => worktrees.requestScan()),
        }),
        "worktrees clean": cliCommand({
          summary: "Clean reviewed working folders and branches",
          positionals: [
            {
              name: "scanId",
              description: "Saved scan ID",
              required: true,
            },
          ],
          options: { yes: YES },
          run: (input) =>
            output(async () => {
              if (!input.options.yes)
                throw new Error("Pass --yes to clean the reviewed items.");

              return worktrees.cleanSaved(input.positionals.scanId);
            }),
        }),
        "worktrees preview-broken-folder": cliCommand({
          summary:
            "Verify an unused managed folder against a retained ref and preview folder-only removal",
          options: {
            environment: {
              type: "string",
              description: "Managed worktree environment ID",
            },
            repo: {
              type: "string",
              description:
                "Configured project repository path on the worktree's machine",
            },
            ref: {
              type: "string",
              description:
                "Full retained ref, for example refs/remotes/origin/backup/work",
            },
          },
          run: ({ options }) =>
            output(() =>
              api.sdk.plugins.callRpc({
                pluginId: "environment-git-worktree",
                method: "previewMissingRegistrationCleanup",
                outputSchema: z.object({
                  token: z.string(),
                  path: z.string(),
                  ref: z.string(),
                  head: z.string(),
                  fileCount: z.number(),
                  bytes: z.number(),
                }),
                input: {
                  environmentId: required(options.environment, "environment"),
                  sourcePath: required(options.repo, "repo"),
                  ref: required(options.ref, "ref"),
                },
              }),
            ),
        }),
        "worktrees remove-broken-folder": cliCommand({
          summary:
            "Request removal of one verified broken folder through its Worktree provider",
          positionals: [
            {
              name: "token",
              description: "Token from preview-broken-folder",
              required: true,
            },
          ],
          options: {
            "hook-stopped": {
              type: "boolean",
              description:
                "Confirm that the interrupted environment hook has stopped",
            },
            yes: YES,
          },
          run: ({ options, positionals }) =>
            output(async () => {
              if (!options.yes || !options["hook-stopped"])
                throw new Error(
                  "Pass --hook-stopped --yes after verifying that the hook has stopped and approving this folder's removal.",
                );

              return api.sdk.plugins.callRpc({
                pluginId: "environment-git-worktree",
                method: "confirmMissingRegistrationCleanup",
                outputSchema: z.object({
                  state: z.literal("requested"),
                  environmentId: z.string(),
                  path: z.string(),
                }),
                input: { token: positionals.token, hookStopped: true },
              });
            }),
        }),
        cleanup: cliCommand({
          summary: "Start background cleanup; read progress with storage usage",
          options: {
            machine: MACHINE,
            kind: {
              type: "string",
              description:
                "orphans, development, worktrees, or externalWorktrees",
            },
            yes: YES,
          },
          run: ({ options }) =>
            output(async () => {
              if (!options.yes)
                throw new Error("Pass --yes to confirm cleanup.");
              const kind = options.kind;

              if (
                kind !== "orphans" &&
                kind !== "development" &&
                kind !== "worktrees" &&
                kind !== "externalWorktrees"
              )
                throw new Error(
                  "Use --kind orphans, development, worktrees, or externalWorktrees.",
                );
              await storage.startCleanup({
                hostId: required(options.machine, "machine"),
                kind,
              });

              return { started: true };
            }),
        }),
        retention: cliCommand({
          summary:
            "Show policy and last run, preview thresholds, or save with --save --yes",
          options: {
            "archive-after": {
              type: "string",
              description: "Idle days before archiving, or never",
            },
            "delete-after": {
              type: "string",
              description: "Archived days before deleting, or never",
            },
            "delete-storage-on-archive": {
              type: "string",
              description:
                "Delete thread storage once a day after 3 hours archived: true or false",
            },
            "delete-dev-data-on-checkout-removal": {
              type: "string",
              description:
                "Delete development data for missing checkouts: true or false",
            },
            save: {
              type: "boolean",
              description: "Save the supplied settings",
            },
            run: {
              type: "boolean",
              description: "Run the saved retention policy now",
            },
            yes: YES,
          },
          run: (input) =>
            output(async () => {
              const cleanup = input.options["delete-storage-on-archive"];

              const devCleanup =
                input.options["delete-dev-data-on-checkout-removal"];

              const hasChanges =
                input.options["archive-after"] !== undefined ||
                input.options["delete-after"] !== undefined ||
                cleanup !== undefined ||
                devCleanup !== undefined;

              if (input.options.run) {
                if (input.options.save || hasChanges)
                  throw new Error(
                    "Use --run --yes for the saved policy. Save changes separately.",
                  );

                if (!input.options.yes)
                  throw new Error(
                    "Pass --run --yes to run the saved retention policy.",
                  );
                await service.sweep();

                return service.state();
              }

              const state = await service.state();

              const policy = policySchema.parse({
                deleteStorageOnArchive: booleanSetting(
                  cleanup,
                  state.policy.deleteStorageOnArchive,
                  "delete-storage-on-archive",
                ),
                deleteDevDataOnCheckoutRemoval: booleanSetting(
                  devCleanup,
                  state.policy.deleteDevDataOnCheckoutRemoval,
                  "delete-dev-data-on-checkout-removal",
                ),
                archiveAfterDays: days(
                  input.options["archive-after"],
                  state.policy.archiveAfterDays,
                ),
                deleteAfterDays: days(
                  input.options["delete-after"],
                  state.policy.deleteAfterDays,
                ),
              });

              if (input.options.save) {
                if (!input.options.yes)
                  throw new Error(
                    "Preview first, then pass --save --yes to confirm the policy.",
                  );

                return service.configure(policy);
              }

              if (hasChanges)
                return { policy, preview: await service.preview(policy) };

              return state;
            }),
        }),
        usage: cliCommand({
          summary:
            "Read cached machine usage; --rescan starts a background scan, rerun to see results",
          options: {
            machine: MACHINE,
            caches: {
              type: "boolean",
              description:
                "Include read-only cache measurements with --rescan --machine",
            },
            rescan: {
              type: "boolean",
              description:
                "Start a scan of --machine, or of every online machine",
            },
          },
          run: (input) =>
            output(async () => {
              if (
                input.options.caches &&
                (!input.options.machine || !input.options.rescan)
              )
                throw new Error("Use --caches with --rescan and --machine.");

              if (input.options.rescan)
                return input.options.machine
                  ? storage.scanHost({
                      hostId: input.options.machine,
                      includeCaches: input.options.caches,
                    })
                  : storage.scanAll();

              return input.options.machine
                ? storage.host({
                    hostId: input.options.machine,
                  })
                : storage.hosts();
            }),
        }),
        "remove-orphans": cliCommand({
          summary: "Remove orphaned storage from the last scan",
          options: { machine: MACHINE, yes: YES },
          run: (input) =>
            output(async () => {
              if (!input.options.yes)
                throw new Error(
                  "Pass --yes to permanently remove orphaned storage.",
                );

              return storage.removeOrphans({
                hostId: required(input.options.machine, "machine"),
              });
            }),
        }),
        "clear-large-files": cliCommand({
          summary:
            "Delete files of 10 MB or more from archived threads on --machine, or on every scanned online machine",
          options: { machine: MACHINE, yes: YES },
          run: (input) =>
            output(async () => {
              if (!input.options.yes)
                throw new Error(
                  "Pass --yes to permanently delete large files from archived threads.",
                );

              return storage.clearLargeFiles({
                hostId: input.options.machine ?? null,
              });
            }),
        }),
        "retry-worktree-cleanup": cliCommand({
          summary: "Retry cleanup of leftover worktrees",
          options: { machine: MACHINE },
          run: (input) =>
            output(async () => {
              return storage.retryWorktreeCleanup({
                hostId: required(input.options.machine, "machine"),
              });
            }),
        }),
        "remove-external-worktrees": cliCommand({
          summary:
            "Remove reviewed external working folders and keep their branches",
          options: {
            machine: MACHINE,
            path: {
              type: "string",
              description:
                "Remove only this worktree path from the last scan (default: every worktree created outside Omnyo)",
            },
            force: {
              type: "boolean",
              description:
                "Legacy option. The shared worktree cleanup refuses forced removal.",
            },
            yes: YES,
          },
          run: (input) =>
            output(async () => {
              if (!input.options.yes)
                throw new Error(
                  "Pass --yes to permanently delete these worktree checkouts.",
                );
              const hostId = required(input.options.machine, "machine");

              if (input.options.path === undefined) {
                if (input.options.force)
                  throw new Error("--force requires --path.");

                return storage.removeExternalWorktrees({ hostId, paths: null });
              }

              return storage.removeExternalWorktrees({
                hostId,
                paths: [input.options.path],
                force: input.options.force === true,
              });
            }),
        }),
        "clear-thread": cliCommand({
          summary: "Empty a stopped thread's storage directory",
          options: {
            thread: { type: "string", description: "Thread ID" },
            yes: YES,
          },
          run: (input) =>
            output(async () => {
              if (!input.options.yes)
                throw new Error(
                  "Pass --yes to permanently clear thread storage.",
                );

              return storage.clearThread({
                threadId: required(input.options.thread, "thread"),
              });
            }),
        }),
        "clear-archived-files": cliCommand({
          summary:
            "Clear all stored files from archived, stopped, unpinned threads on a machine",
          options: { machine: MACHINE, yes: YES },
          run: (input) =>
            output(async () => {
              if (!input.options.yes)
                throw new Error(
                  "Pass --yes to permanently clear archived thread files.",
                );

              return storage.clearArchivedFiles({
                hostId: required(input.options.machine, "machine"),
              });
            }),
        }),
        "remove-dev-instances": cliCommand({
          summary:
            "Remove ~/.omnyo-dev instances whose source checkout no longer exists, stopping servers still running from them",
          options: {
            machine: MACHINE,
            instance: {
              type: "string",
              description:
                "Remove only this ~/.omnyo-dev entry, stopping its dev server first if it is running (default: every instance with a missing checkout)",
            },
            yes: YES,
          },
          run: (input) =>
            output(async () => {
              if (!input.options.yes)
                throw new Error(
                  "Pass --yes to stop their servers and permanently remove development instance data.",
                );

              return storage.removeDevInstances({
                hostId: required(input.options.machine, "machine"),
                ...(input.options.instance === undefined
                  ? { names: null }
                  : { names: [input.options.instance], stopRunning: true }),
              });
            }),
        }),
      },
    }),
  );
}
