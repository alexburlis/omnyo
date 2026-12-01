import { useEffect, useId, useMemo, useRef, useState } from "react";

import { errorFromCatch, newRequestId, type SmError, useSmClient } from "../data/client.js";
import type { JsonObject, JsonValue } from "../data/contract.js";
import { useEnvironments, useVersion, useVersions } from "../data/hooks.js";
import { useQueryStore } from "../data/query.js";
import { Button, Dialog, ErrorAlert, Field, Skeleton } from "../primitives.js";
import { useGo } from "../shell.js";

function valueText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return "";

  if (Array.isArray(value) || value instanceof Object) return JSON.stringify(value);

  return String(value);
}

type StartSubmitState =
  | { kind: "idle"; requestId: string; error: SmError | null }
  | { kind: "submitting"; requestId: string };

export function StartInstanceDialog({
  machineId,
  projectId,
  initialVersionId,
  onClose,
}: {
  machineId: string;
  projectId: string | null;
  initialVersionId: string | null;
  onClose(): void;
}) {
  const client = useSmClient();
  const store = useQueryStore();
  const go = useGo();
  const versions = useVersions(machineId);
  const environments = useEnvironments(projectId);
  const latest = [...(versions.data ?? [])].sort((a, b) => b.number - a.number)[0];
  const [versionId, setVersionId] = useState<string | null>(initialVersionId);
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, string>>({});

  const [submitState, setSubmitState] = useState<StartSubmitState>(() => ({
    kind: "idle",
    requestId: newRequestId(),
    error: null,
  }));

  const submitStateRef = useRef(submitState);
  submitStateRef.current = submitState;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const versionField = useId();
  const environmentField = useId();
  const chosenVersion = versionId ?? latest?.versionId ?? null;
  const version = useVersion(machineId, chosenVersion);
  const definition = version.data?.definition;

  const rotateRequestOnEdit = () => {
    setSubmitState((previous) =>
      previous.kind === "idle" && previous.error !== null
        ? { kind: "idle", requestId: newRequestId(), error: null }
        : previous.kind === "idle"
          ? { ...previous, requestId: newRequestId() }
          : previous,
    );
  };

  const properties = useMemo(
    () => Object.entries(definition?.contextSchema.properties ?? {}),
    [definition],
  );

  const externalWrite = (definition?.states ?? []).filter(
    (state) =>
      (state.kind === "agent" || state.kind === "command") && state.effect === "external-write",
  );

  const context = (): JsonObject => {
    const base: JsonObject = { ...definition?.initialContext };

    for (const [key, schema] of properties) {
      const text = overrides[key];

      if (text === undefined) continue;

      if (schema.type === "number" || schema.type === "integer") base[key] = Number(text);
      else if (schema.type === "boolean") base[key] = text === "true";
      else if (schema.type === "string") base[key] = text;
    }

    return base;
  };

  const start = async () => {
    if (
      chosenVersion === null ||
      environmentId === null ||
      submitStateRef.current.kind === "submitting"
    )
      return;

    const { requestId } = submitStateRef.current;
    const next: StartSubmitState = { kind: "submitting", requestId };
    submitStateRef.current = next;
    setSubmitState(next);

    try {
      const created = await client.call("sm_instance_start", {
        machineId,
        versionId: chosenVersion,
        environmentId,
        context: context(),
        requestId,
      });

      if (!mountedRef.current) return;

      store.refetchMatching("machines:");
      store.refetchMatching(`instances:${machineId}`);
      onClose();
      go({
        screen: "instance",
        machineId,
        instanceId: created.instanceId,
        view: "graph",
        selection: null,
      });
    } catch (caught) {
      if (!mountedRef.current) return;

      setSubmitState({
        kind: "idle",
        requestId,
        error: errorFromCatch(caught instanceof Error ? caught : null),
      });
    }
  };

  const error = submitState.kind === "idle" ? submitState.error : null;
  const pending = submitState.kind === "submitting";

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Start instance"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={chosenVersion === null || environmentId === null}
            disabledReason="Choose a version and an environment."
            pending={pending}
            onClick={() => void start()}
          >
            Start
          </Button>
        </>
      }
    >
      {versions.data === undefined ? <Skeleton rows={2} /> : null}
      {versions.error === null ? null : (
        <ErrorAlert error={versions.error} onRetry={versions.refetch} />
      )}
      {versions.data !== undefined ? (
        <Field label="Version" htmlFor={versionField}>
          <select
            id={versionField}
            className="stm-input"
            value={chosenVersion ?? ""}
            onChange={(event) => {
              setVersionId(event.target.value);
              rotateRequestOnEdit();
            }}
          >
            {[...versions.data]
              .sort((a, b) => b.number - a.number)
              .map((item) => (
                <option key={item.versionId} value={item.versionId}>
                  v{item.number}
                  {item.versionId === latest?.versionId ? " (latest)" : ""}
                </option>
              ))}
          </select>
        </Field>
      ) : null}
      <Field
        label="Environment"
        htmlFor={environmentField}
        hint="Steps without their own environment run here."
        error={error?.code === "ENVIRONMENT_LIFETIME_UNSUPPORTED" ? error.message : null}
      >
        <select
          id={environmentField}
          className="stm-input"
          value={environmentId ?? ""}
          onChange={(event) => {
            setEnvironmentId(event.target.value.length > 0 ? event.target.value : null);
            rotateRequestOnEdit();
          }}
        >
          <option value="">
            {environments.data === undefined ? "Loading environments…" : "Choose an environment"}
          </option>
          {(environments.data ?? []).map((environment) => (
            <option
              key={environment.environmentId}
              value={environment.environmentId}
              disabled={!environment.available}
            >
              {environment.label}
              {environment.available ? "" : " (offline)"}
              {environment.persistent ? "" : " (may be retired)"}
            </option>
          ))}
        </select>
      </Field>
      {properties.length > 0 ? (
        <fieldset className="stm-field">
          <legend className="text-xs font-medium text-muted-foreground p-0">Initial context</legend>
          {properties.map(([key, schema]) => (
            <label key={key} className="grid grid-cols-[minmax(96px,30%)_1fr] items-center gap-2">
              <span className="font-mono m-0 text-sm">{key}</span>
              <input
                className="stm-input"
                value={overrides[key] ?? valueText(definition?.initialContext[key])}
                onChange={(event) => {
                  const next = event.target.value;
                  setOverrides((current) => ({ ...current, [key]: next }));
                  rotateRequestOnEdit();
                }}
                disabled={schema.type === "object" || schema.type === "array"}
              />
            </label>
          ))}
        </fieldset>
      ) : null}
      <p className="m-0 text-sm text-muted-foreground">
        Starting creates a chat for this run in the machine's project. Step chats nest under it, and
        its decisions open there, so they reach your Inbox.
      </p>
      {externalWrite.length > 0 ? (
        <div className="stm-field">
          <span className="text-xs font-medium text-muted-foreground p-0">Authority</span>
          <ul className="m-0 pl-4 flex flex-col gap-1">
            {externalWrite.map((state) => (
              <li key={state.id} className="m-0 text-sm">
                {state.title}: will stop and ask. Verifiable approval isn't available yet.
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error === null || error.code === "ENVIRONMENT_LIFETIME_UNSUPPORTED" ? null : (
        <ErrorAlert error={error} />
      )}
    </Dialog>
  );
}
