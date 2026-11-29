import {
  experimental_PermissionModePicker as PermissionModePicker,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useProviders as useProviders,
  type ExperimentalProviderModelPickerRouting,
} from "@omnyo/plugin-sdk/app";
import { useEffect, useState } from "react";

import type { Execution, PermissionMode } from "../data/contract.js";
import { Button } from "../primitives.js";

export function routingFor(
  environmentId: string | null,
): ExperimentalProviderModelPickerRouting | undefined {
  return environmentId === null ? undefined : { kind: "environment", environmentId };
}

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
  const [candidate, setCandidate] = useState<Execution | null>(null);
  const [seedError, setSeedError] = useState<string | null>(null);
  const providers = useProviders();
  const routing = routingFor(environmentId);

  const begin = () => {
    setSeedError(null);

    const provider = providers.providers.find((item) => item.available);

    if (provider === undefined) {
      setSeedError(
        providers.status === "loading"
          ? "Loading providers…"
          : "No available provider on this machine.",
      );

      return;
    }

    setCandidate({ providerId: provider.id, model: "", reasoningLevel: "" });
  };

  useEffect(() => {
    if (value !== null) setCandidate(null);
  }, [value]);

  if (value !== null && candidate === null)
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

  if (candidate !== null)
    return (
      <div className="stm-field">
        <span className="text-xs font-medium text-muted-foreground p-0">Model</span>
        <ProviderModelPicker
          value={candidate}
          onChange={setCandidate}
          routing={routing}
          disabled={disabled}
        />
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="primary"
            disabled={candidate.model.length === 0 || disabled}
            onClick={() => onCommit(candidate)}
          >
            Use this model
          </Button>
          <Button variant="ghost" onClick={() => setCandidate(null)}>
            Cancel
          </Button>
        </div>
        <p className="m-0 text-xs text-muted-foreground">
          No model is chosen until you confirm one.
        </p>
      </div>
    );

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
