import { createHash } from "node:crypto";
import { output } from "./cli-output.js";
import { cliCommand, PLUGIN_CLI_OUTPUT_MAX_BYTES } from "@omnyo/plugin-sdk";
import {
  budgetScopeFields,
  managedAdminRequestSchema,
  type ManagedState,
} from "./managed-contract.js";
import type { ManagedService } from "./managed-service.js";

const yes = {
  type: "boolean",
  description:
    "Confirm the exact administrative action; this does not create a native owner grant",
} as const;

const previewDigest = {
  type: "string",
  description: "Digest returned by the exact preceding preview",
} as const;

function inventoryPage(state: ManagedState, cursor?: string) {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

  if (cursor === undefined && size(state) + 1 <= PLUGIN_CLI_OUTPUT_MAX_BYTES)
    return state;

  const rows = [...state.allocations].sort(
    (a, b) =>
      a.hostId.localeCompare(b.hostId) ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id),
  );

  const inventory = rows.map((row) =>
    row.hold?.code === "quarantine-missing" ||
    row.hold?.code === "quarantine-unverified"
      ? { ...row, hold: { ...row.hold, at: 0 } }
      : row,
  );

  const hash = createHash("sha256").update(
    JSON.stringify([state.policy, state.failures, inventory]),
  );

  const cursorAt = (index: number) =>
    `${index}.${hash.copy().update(String(index)).digest("hex")}`;

  const offset = cursor === undefined ? 0 : Number.parseInt(cursor, 10);

  if (
    cursor !== undefined &&
    (!Number.isSafeInteger(offset) ||
      offset <= 0 ||
      offset >= rows.length ||
      cursor !== cursorAt(offset))
  )
    throw new Error("Invalid or stale cursor. Restart with managed list.");

  const allocations: ManagedState["allocations"] = [];

  const page = (nextCursor: string | null) => ({
    ...state,
    allocations,
    page: { offset, total: rows.length, nextCursor },
  });

  let bytes = size(page(cursorAt(rows.length))) + 1;

  for (let i = offset; i < rows.length; i++) {
    const row = rows[i]!;
    bytes += size(row) + (allocations.length ? 1 : 0);

    if (bytes > PLUGIN_CLI_OUTPUT_MAX_BYTES) break;
    allocations.push(row);
  }

  if (allocations.length === 0)
    throw new Error(
      "A managed inventory entry or its diagnostics exceed the CLI output limit.",
    );
  const end = offset + allocations.length;

  return page(end === rows.length ? null : cursorAt(end));
}

export function managedCliCommands(service: ManagedService) {
  return {
    managed: cliCommand({
      summary:
        "Inspect, review, restore or purge managed scratch (JSON output)",
      positionals: [
        {
          name: "action",
          description:
            "list, inspect, review, restore, purge, purge-preview, purge-batch, namespace-preview or namespace-reanchor",
        },
      ],
      options: {
        cursor: {
          type: "string",
          description:
            "Continue managed list with page.nextCursor from an oversized inventory response",
        },
        machine: { type: "string", description: "Allocation's host ID" },
        id: { type: "string", description: "Managed allocation ID" },
        revision: {
          type: "integer",
          min: 1,
          max: Number.MAX_SAFE_INTEGER,
          description: "Exact allocation revision from inspect",
        },
        "snapshot-digest": {
          type: "string",
          description: "Exact snapshot digest from inspect",
        },
        items: {
          type: "string",
          description:
            "JSON array of exact hostId/id/revision/snapshotDigest references for a bounded purge batch",
        },
        "preview-digest": previewDigest,
        yes,
      },
      run: ({ positionals, options }) =>
        output(async () => {
          const action = positionals.action ?? "list";

          const allowed = new Set(
            action === "list"
              ? ["cursor"]
              : action === "namespace-preview"
                ? ["machine"]
                : action === "namespace-reanchor"
                  ? ["machine", "preview-digest", "yes"]
                  : action === "inspect"
                    ? ["machine", "id"]
                    : action === "purge-preview"
                      ? ["items"]
                      : action === "purge-batch"
                        ? ["items", "preview-digest", "yes"]
                        : [
                            "machine",
                            "id",
                            "revision",
                            "snapshot-digest",
                            "yes",
                          ],
          );

          for (const [name, value] of Object.entries(options))
            if (value !== undefined && value !== false && !allowed.has(name))
              throw new Error(`--${name} does not apply to managed ${action}.`);

          if (
            [
              "review",
              "restore",
              "purge",
              "purge-batch",
              "namespace-reanchor",
            ].includes(action) &&
            !options.yes
          )
            throw new Error(
              "Pass --yes to confirm this exact administrative action.",
            );

          const input =
            action === "list"
              ? { action }
              : action === "namespace-preview" ||
                  action === "namespace-reanchor"
                ? {
                    action,
                    hostId: options.machine,
                    ...(action === "namespace-reanchor"
                      ? { previewDigest: options["preview-digest"] }
                      : {}),
                  }
                : action === "purge-preview" || action === "purge-batch"
                  ? {
                      action,
                      items: JSON.parse(options.items ?? "null"),
                      ...(action === "purge-batch"
                        ? { previewDigest: options["preview-digest"] }
                        : {}),
                    }
                  : action === "inspect"
                    ? { action, hostId: options.machine, id: options.id }
                    : {
                        action,
                        hostId: options.machine,
                        id: options.id,
                        revision: options.revision,
                        snapshotDigest: options["snapshot-digest"],
                      };

          const state = await service.request(
            managedAdminRequestSchema.parse(input),
          );

          return action === "list" ||
            action === "namespace-preview" ||
            action === "namespace-reanchor"
            ? inventoryPage(state, options.cursor)
            : state;
        }),
    }),
    "managed-policy": cliCommand({
      summary:
        "Show or preview managed policy; save the exact preview with --save --yes",
      options: {
        mode: {
          type: "enum",
          values: ["review", "owner-approved"],
          description:
            "Require review or admit existing native grants automatically",
        },
        "automatic-expiry": {
          type: "enum",
          values: ["true", "false"],
          description:
            "Enable or disable automatic purge after a fresh seven-day holding period",
        },
        "budget-scope": {
          type: "enum",
          values: ["shared", "machine"],
          description:
            "Apply the quarantine budget across all machines or separately on each machine",
        },
        "budget-bytes": {
          type: "integer",
          min: 1,
          max: Number.MAX_SAFE_INTEGER,
          description: "Maximum logical bytes admitted to quarantine",
        },
        "expected-revision": {
          type: "integer",
          min: 0,
          max: Number.MAX_SAFE_INTEGER,
          description: "Policy revision returned with the preview",
        },
        "preview-digest": previewDigest,
        save: {
          type: "boolean",
          description: "Save the exact previewed policy",
        },
        yes,
      },
      run: ({ options }) =>
        output(async () => {
          if (
            !options.save &&
            (options.yes ||
              options["expected-revision"] !== undefined ||
              options["preview-digest"] !== undefined)
          )
            throw new Error(
              "--yes, --expected-revision and --preview-digest require --save.",
            );
          const state = await service.state();

          const changed =
            options.mode !== undefined ||
            options["automatic-expiry"] !== undefined ||
            options["budget-scope"] !== undefined ||
            options["budget-bytes"] !== undefined;

          if (!changed && !options.save) return inventoryPage(state);

          const policy = {
            mode: options.mode ?? state.policy.mode,
            automaticExpiry:
              options["automatic-expiry"] === undefined
                ? state.policy.automaticExpiry
                : options["automatic-expiry"] === "true",
            ...budgetScopeFields(
              options["budget-scope"] ?? state.policy.budgetScope,
            ),
            quarantineBudgetBytes:
              options["budget-bytes"] ?? state.policy.quarantineBudgetBytes,
          };

          if (!options.save)
            return inventoryPage(
              await service.request({ action: "policy-preview", policy }),
            );

          if (!options.yes)
            throw new Error(
              "Preview first, then pass --save --yes with --expected-revision and --preview-digest.",
            );

          return inventoryPage(
            await service.request(
              managedAdminRequestSchema.parse({
                action: "configure",
                policy,
                expectedRevision: options["expected-revision"],
                previewDigest: options["preview-digest"],
              }),
            ),
          );
        }),
    }),
  };
}
