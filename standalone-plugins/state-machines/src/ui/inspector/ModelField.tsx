import {
  experimental_PermissionModePicker as PermissionModePicker,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useProviders as useProviders,
  type ExperimentalProviderModelPickerRouting,
} from "@omnyo/plugin-sdk/app";
import { useState } from "react";

import type { Execution, PermissionMode } from "../data/contract.js";
import { Button } from "../primitives.js";

export function routingFor(
  environmentId: string | null,
): ExperimentalProviderModelPickerRouting | undefined {
  return environmentId === null ? undefined : { kind: "environment", environmentId };
}

type ModelPickState =
  | { kind: "idle"; error: string | null }
  | { kind: "picking"; candidate: Execution };

export function ModelField({
  value,
  environmentId,
  disabled,
  error,
  onCommit,
}: {
  value: Execution | null;
  environmentId: string | null;
  disabled: boolean;
  error: string | null;
  onCommit(value: Execution): void;
}) {
  const [pick, setPick] = useState<ModelPickState>({ kind: "idle", error: null });
  const providers = useProviders();
  const routing = routingFor(environmentId);

  const begin = () => {
    const provider = providers.providers.find((item) => item.available);

    if (provider === undefined) {
      setPick({
        kind: "idle",
        error:
          providers.status === "loading"
            ? "Loading providers…"
            : "No available provider on this machine.",
      });

      return;
    }

    setPick({
      kind: "picking",
      candidate: { providerId: provider.id, model: "", reasoningLevel: "" },
    });
  };

  if (value !== null)
    return (
      <div className="stm-field">
        <span className="text-xs font-medium text-muted-foreground p-0">Model</span>
        <ProviderModelPicker
          value={value}
          onChange={onCommit}
          routing={routing}
          disabled={disabled}
        />
      </div>
    );

  if (pick.kind === "picking")
    return (
      <div className="stm-field">
        <span className="text-xs font-medium text-muted-foreground p-0">Model</span>
        <ProviderModelPicker
          value={pick.candidate}
          onChange={(candidate) => setPick({ kind: "picking", candidate })}
          routing={routing}
          disabled={disabled}
        />
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="primary"
            disabled={pick.candidate.model.length === 0 || disabled}
            onClick={() => {
              const chosen = pick.candidate;
              setPick({ kind: "idle", error: null });
              onCommit(chosen);
            }}
          >
            Use this model
          </Button>
          <Button variant="ghost" onClick={() => setPick({ kind: "idle", error: null })}>
            Cancel
          </Button>
        </div>
        <p className="m-0 text-xs text-muted-foreground">
          No model is chosen until you confirm one.
        </p>
      </div>
    );

  const seedError = pick.error;

  return (
    <div className={`stm-field${error ? " stm-field--error" : ""}`}>
      <span className="text-xs font-medium text-muted-foreground p-0">Model</span>
      <Button disabled={disabled} onClick={begin}>
        Choose a model
      </Button>
      {seedError !== null ? (
        <p className="m-0 text-xs text-destructive-text">{seedError}</p>
      ) : error === null ? null : (
        <p className="m-0 text-xs text-destructive-text">{error}</p>
      )}
    </div>
  );
}

export function PermissionField({
  value,
  providerId,
  environmentId,
  disabled,
  onCommit,
}: {
  value: PermissionMode;
  providerId: string | null;
  environmentId: string | null;
  disabled: boolean;
  onCommit(value: PermissionMode): void;
}) {
  if (providerId === null)
    return (
      <div className="stm-field">
        <span className="text-xs font-medium text-muted-foreground p-0">Permission mode</span>
        <p className="m-0 text-xs text-muted-foreground">Choose a model first.</p>
      </div>
    );

  return (
    <div className="stm-field">
      <span className="text-xs font-medium text-muted-foreground p-0">Permission mode</span>
      <PermissionModePicker
        providerId={providerId}
        value={value}
        onChange={onCommit}
        routing={routingFor(environmentId)}
        disabled={disabled}
        align="start"
      />
    </div>
  );
}
