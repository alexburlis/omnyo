import { output } from "./cli-output.js";
import { recoverySummary } from "./managed-recovery-preview.js";
import { cliCommand, PLUGIN_CLI_OUTPUT_MAX_BYTES } from "@omnyo/plugin-sdk";
import {
  budgetScopeFields,
  managedAdminRequestSchema,
  type ManagedAdminRequest,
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

const exactOptions = ["machine", "id", "revision", "snapshot-digest"];

const overrideOptions = [...exactOptions, "override", "yes"];

const batchOptions = ["items", "preview-digest", "yes"];

const managedOptions = new Map(
  Object.entries({
    list: ["limit", "offset"],
    "recovery-preview": ["limit", "offset", "machine"],
    investigate: ["items"],
    "receipt-preview": exactOptions,
    "receipt-repair": [...exactOptions, "preview-digest", "yes"],
    "recovery-review-preview": ["items"],
    "recovery-review-batch": batchOptions,
    inspect: ["machine", "id"],
    review: overrideOptions,
    approve: overrideOptions,
    restore: [...exactOptions, "yes"],
    purge: overrideOptions,
    "purge-preview": ["items"],
    "purge-batch": batchOptions,
    "namespace-preview": ["machine"],
    "namespace-reanchor": ["machine", "preview-digest", "yes"],
  } satisfies Record<
    Exclude<ManagedAdminRequest["action"], "policy-preview" | "configure">,
    string[]
  >),
);

function inventoryPage(state: ManagedState, limit: number, offset = 0) {
  const total = state.allocations.length;

  return {
    ...state,
    allocations: state.allocations.slice(offset, offset + limit),
    total,
    nextOffset: offset + limit < total ? offset + limit : null,
  };
}

function fits(value: ManagedState) {
  return (
    Buffer.byteLength(JSON.stringify(value)) + 1 <= PLUGIN_CLI_OUTPUT_MAX_BYTES
  );
}

function firstPage(state: ManagedState) {
  if (fits(state)) return state;

  for (let limit = 50; limit > 0; limit = Math.floor(limit / 2)) {
    const page = inventoryPage(state, limit);

    if (fits(page)) return page;
  }

  const receipt = inventoryPage(state, 0);

  if (fits(receipt)) return receipt;
  throw new Error("Managed diagnostics exceed the CLI output limit.");
}

export function managedCliCommands(service: ManagedService) {
  return {
    managed: cliCommand({
      summary:
        "Inspect managed scratch, repair legacy receipts, review, restore or purge (JSON output)",
      positionals: [
        {
          name: "action",
          description: [...managedOptions.keys()].join(", "),
        },
      ],
      options: {
        limit: {
          type: "integer",
          min: 1,
          max: 1000,
          description: "Maximum allocations to show from a fresh inventory",
        },
        offset: {
          type: "integer",
          min: 0,
          max: Number.MAX_SAFE_INTEGER,
          description: "First allocation to show with --limit",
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
            "JSON array of exact hostId/id/revision/snapshotDigest references. Up to 10 for investigation, 50 for recovery review or 100 for permanent removal.",
        },
        "preview-digest": previewDigest,
        override: {
          type: "boolean",
          description:
            "Admin override to approve or purge a held or revoked allocation while preserving physical safety checks",
        },
        yes,
      },
      run: ({ positionals, options }) =>
        output(async () => {
          const action = positionals.action ?? "list";

          const allowed = managedOptions.get(action);

          if (!allowed) throw new Error("Unknown managed action.");

          for (const [name, value] of Object.entries(options))
            if (
              value !== undefined &&
              value !== false &&
              !allowed.includes(name)
            )
              throw new Error(`--${name} does not apply to managed ${action}.`);

          if (allowed.includes("yes") && !options.yes)
            throw new Error(
              "Pass --yes to confirm this exact administrative action.",
            );

          if (allowed.includes("preview-digest") && !options["preview-digest"])
            throw new Error("Pass --preview-digest from the matching preview.");

          if (options.offset !== undefined && options.limit === undefined)
            throw new Error("--offset requires --limit.");

          const state = await service.request(
            managedAdminRequestSchema.parse({
              action,
              ...(options.machine !== undefined && { hostId: options.machine }),
              ...(options.id !== undefined && { id: options.id }),
              ...(options.revision !== undefined && {
                revision: options.revision,
              }),
              ...(options["snapshot-digest"] !== undefined && {
                snapshotDigest: options["snapshot-digest"],
              }),
              ...(options["preview-digest"] !== undefined && {
                previewDigest: options["preview-digest"],
              }),
              ...(options.items !== undefined && {
                items: JSON.parse(options.items),
              }),
              ...(options.override && { override: true }),
            }),
          );

          if (action === "recovery-preview") {
            const { rows, ...summary } = recoverySummary(state.allocations);
            const { offset = 0, limit = 50 } = options;

            return {
              ...summary,
              failures: state.failures,
              guidance:
                "This list shows saved evidence. Use investigate to recheck the files. A match cannot authorize cleanup. Preview recovered releases with recovery-review-preview before approval.",
              allocations: rows.slice(offset, offset + limit),
              nextOffset: offset + limit < rows.length ? offset + limit : null,
            };
          }

          if (action === "receipt-preview" || action === "receipt-repair")
            return {
              ...state,
              guidance:
                action === "receipt-preview"
                  ? "Check preview.receiptOutputs. To record the matches, use receipt-repair with the same allocation flags and --preview-digest <preview.digest> --yes."
                  : "Receipt repair leaves files in place. Cleanup requires a separate review and seven days in quarantine before removal.",
            };

          if (action !== "list") return firstPage(state);

          const { limit, offset } = options;

          const result =
            limit === undefined ? state : inventoryPage(state, limit, offset);

          if (!fits(result))
            throw new Error(
              "Managed inventory exceeds the CLI output limit. Use managed list --limit with a smaller page and --offset, or inspect a single allocation.",
            );

          return result;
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

          if (!changed && !options.save) return firstPage(state);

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
            return firstPage(
              await service.request({ action: "policy-preview", policy }),
            );

          if (!options.yes)
            throw new Error(
              "Preview first, then pass --save --yes with --expected-revision and --preview-digest.",
            );

          return firstPage(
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
