import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { parseDisplayJson } from "../attention/plain-copy.js";
import { errorFromCatch, newRequestId, SmError, useSmClient } from "../data/client.js";
import type { InstanceView, JsonObject, MachineDefinition } from "../data/contract.js";
import { useQueryStore } from "../data/query.js";
import { Alert, Button, Dialog, ErrorAlert } from "../primitives.js";
import { shortId, useAnnounce, useGo } from "../shell.js";
import { refreshSidebarStore } from "../sidebar/project-sidebar.js";

type UpgradeState =
  | { kind: "confirming"; stopRequestId: string; startRequestId: string }
  | { kind: "stopping"; stopRequestId: string; startRequestId: string }
  | { kind: "awaiting-stop"; startRequestId: string; error: SmError | null }
  | { kind: "starting"; startRequestId: string }
  | {
      kind: "failed";
      stage: "stop" | "start";
      stopRequestId: string;
      startRequestId: string;
      error: SmError;
    };

function mergeReadOnlyContext(
  nextDefinition: MachineDefinition,
  currentContext: InstanceView["context"],
): JsonObject {
  const merged: JsonObject = { ...nextDefinition.initialContext };
  const currentByKey = new Map(currentContext.map((entry) => [entry.path, entry.display]));

  for (const [key, schema] of Object.entries(nextDefinition.contextSchema.properties)) {
    if (schema.readOnly !== true) continue;

    const rawDisplay = currentByKey.get(key);

    if (rawDisplay === undefined) continue;

    const value = parseDisplayJson(rawDisplay);

    if (value === undefined) continue;

    if (schema.type === "string") {
      const parsed = z.string().safeParse(value);

      if (!parsed.success) continue;

      if (schema.enum && schema.enum.length > 0 && !schema.enum.includes(parsed.data)) continue;

      if (schema.maxLength !== undefined && parsed.data.length > schema.maxLength) continue;

      merged[key] = parsed.data;
    } else if (schema.type === "boolean") {
      const parsed = z.boolean().safeParse(value);

      if (!parsed.success) continue;

      merged[key] = parsed.data;
    } else if (schema.type === "integer" || schema.type === "number") {
      const parsed = z.number().finite().safeParse(value);

      if (!parsed.success) continue;

      if (schema.type === "integer" && !Number.isInteger(parsed.data)) continue;

      if (schema.minimum !== undefined && parsed.data < schema.minimum) continue;

      if (schema.maximum !== undefined && parsed.data > schema.maximum) continue;

      merged[key] = parsed.data;
    }
  }

  return merged;
}

function resolveInstanceEnvironmentId(instance: InstanceView): string | null {
  const fromStep = instance.steps[0]?.environmentId;

  if (fromStep) return fromStep;

  for (const state of instance.definition.states) {
    if ((state.kind === "agent" || state.kind === "command") && state.action.environmentId) {
      return state.action.environmentId;
    }
  }

  return null;
}

export function UpgradeInstanceDialog({
  instance,
  latestVersionId,
  latestVersionNumber,
  onClose,
}: {
  instance: InstanceView;
  latestVersionId: string;
  latestVersionNumber: number;
  onClose(): void;
}) {
  const client = useSmClient();
  const store = useQueryStore();
  const announce = useAnnounce();
  const go = useGo();

  const [state, setState] = useState<UpgradeState>(() => ({
    kind: "confirming",
    stopRequestId: newRequestId(),
    startRequestId: newRequestId(),
  }));

  const stateRef = useRef(state);
  stateRef.current = state;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const blockedByUnknown = instance.unknownOutcomes.length > 0;
  const needsStop = instance.lifecycle === "running" || instance.lifecycle === "paused";
  const alreadyStopping = instance.lifecycle === "stopping";

  async function launchLatest(startRequestId: string, stopRequestId: string) {
    const next: UpgradeState = { kind: "starting", startRequestId };
    stateRef.current = next;
    setState(next);

    try {
      const targetVersion = await client.call("sm_machine_version_get", {
        machineId: instance.machineId,
        versionId: latestVersionId,
      });

      const environmentId =
        resolveInstanceEnvironmentId(instance) ??
        resolveInstanceEnvironmentId(
          await client.call("sm_instance_inspect", { instanceId: instance.instanceId }),
        );

      if (environmentId === null) {
        throw new SmError(
          "ENVIRONMENT_UNAVAILABLE",
          "Could not determine the current workspace environment.",
        );
      }

      const created = await client.call("sm_instance_start", {
        machineId: instance.machineId,
        versionId: latestVersionId,
        environmentId,
        context: mergeReadOnlyContext(targetVersion.definition, instance.context),
        requestId: startRequestId,
      });

      if (!mountedRef.current) return;

      store.refetchAll();
      refreshSidebarStore();
      announce(`Switched to v${latestVersionNumber}.`);
      onClose();
      go({
        screen: "instance",
        machineId: instance.machineId,
        instanceId: created.instanceId,
        view: "graph",
        selection: null,
      });
    } catch (caught) {
      if (!mountedRef.current) return;

      setState({
        kind: "failed",
        stage: "start",
        stopRequestId,
        startRequestId,
        error: errorFromCatch(caught instanceof Error ? caught : null),
      });
    }
  }

  async function confirmSwitch() {
    const active = stateRef.current;

    if (blockedByUnknown || active.kind === "stopping" || active.kind === "starting") return;

    const stopRequestId =
      active.kind === "confirming" || active.kind === "failed"
        ? active.stopRequestId
        : newRequestId();

    const startRequestId = active.startRequestId;

    if (!needsStop && !alreadyStopping) {
      await launchLatest(startRequestId, stopRequestId);

      return;
    }

    if (alreadyStopping) {
      await checkAndStart(startRequestId);

      return;
    }

    const next: UpgradeState = { kind: "stopping", stopRequestId, startRequestId };
    stateRef.current = next;
    setState(next);

    try {
      const stopped = await client.call("sm_instance_control", {
        instanceId: instance.instanceId,
        expectedControlRevision: instance.controlRevision,
        operation: { kind: "stop" },
        requestId: stopRequestId,
      });

      if (!mountedRef.current) return;

      store.refetchAll();
      refreshSidebarStore();

      if (stopped.lifecycle === "stopping") {
        setState({ kind: "awaiting-stop", startRequestId, error: null });

        return;
      }

      if (stopped.unknownOutcomes.length > 0) {
        setState({
          kind: "awaiting-stop",
          startRequestId,
          error: new SmError(
            "INVOCATION_UNCERTAIN",
            "Resolve the unknown outcome before starting the new version.",
          ),
        });

        return;
      }

      await launchLatest(startRequestId, stopRequestId);
    } catch (caught) {
      if (!mountedRef.current) return;

      setState({
        kind: "failed",
        stage: "stop",
        stopRequestId,
        startRequestId,
        error: errorFromCatch(caught instanceof Error ? caught : null),
      });
    }
  }

  async function checkAndStart(startRequestId: string) {
    try {
      const fresh = await client.call("sm_instance_inspect", { instanceId: instance.instanceId });

      if (!mountedRef.current) return;

      if (fresh.unknownOutcomes.length > 0) {
        setState({
          kind: "awaiting-stop",
          startRequestId,
          error: new SmError(
            "INVOCATION_UNCERTAIN",
            "Resolve the unknown outcome first — it still locks this workspace.",
          ),
        });

        return;
      }

      if (fresh.lifecycle === "stopping" || fresh.lifecycle === "running") {
        setState({
          kind: "awaiting-stop",
          startRequestId,
          error: null,
        });

        return;
      }

      await launchLatest(startRequestId, newRequestId());
    } catch (caught) {
      if (!mountedRef.current) return;

      setState({
        kind: "awaiting-stop",
        startRequestId,
        error: errorFromCatch(caught instanceof Error ? caught : null),
      });
    }
  }

  const busy = state.kind === "stopping" || state.kind === "starting";
  const awaitingStop = state.kind === "awaiting-stop";

  const error = state.kind === "failed" || state.kind === "awaiting-stop" ? state.error : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={`Switch to v${latestVersionNumber}?`}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {awaitingStop ? (
            <Button
              variant="primary"
              pending={busy}
              onClick={() => void checkAndStart(state.startRequestId)}
            >
              Check & start v{latestVersionNumber}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={blockedByUnknown}
              disabledReason="Resolve the unknown outcome first."
              pending={busy}
              onClick={() => void confirmSwitch()}
            >
              {busy
                ? state.kind === "stopping"
                  ? "Stopping…"
                  : `Starting v${latestVersionNumber}…`
                : `Switch to v${latestVersionNumber}`}
            </Button>
          )}
        </>
      }
    >
      <div data-stm-upgrade-dialog="" className="flex flex-col gap-3">
        {blockedByUnknown ? (
          <Alert tone="warning" title="Resolve the unknown outcome first.">
            It still locks this workspace. Run Check outcome on the attention card before switching
            to v{latestVersionNumber}.
          </Alert>
        ) : null}
        {awaitingStop ? (
          <Alert tone="info" title="Stopping the active step…">
            Once the current step stops, click Check &amp; start v{latestVersionNumber}.
          </Alert>
        ) : (
          <p className="m-0 text-sm">
            This stops run <span className="font-mono">{shortId(instance.instanceId)}</span> (v
            {instance.versionNumber}) and starts a new run on{" "}
            <strong>v{latestVersionNumber}</strong> in the same workspace. Valid configuration
            values carry over; runtime issue state resets to defaults.
          </p>
        )}
        {error === null ? null : <ErrorAlert error={error} />}
      </div>
    </Dialog>
  );
}
